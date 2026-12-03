import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    authorizeLearning, purgeLegacyLearningCache, requireLearning, revokeLearning, withLearning
} from '../learning-session.js';
import { escapeHtml, safeLearningUrl } from '../security-render.js';

test('learning is unavailable before login and after logout', async () => {
    await assert.rejects(withLearning(() => assert.fail('Read executed before login')), /Sign in/);
    authorizeLearning('owner', Date.now() + 60000);
    assert.equal(await withLearning(() => 'record'), 'record');
    revokeLearning();
    await assert.rejects(withLearning(() => assert.fail('Read executed after logout')), /Sign in/);
});

test('in-flight results cannot cross a session boundary, even for the same UID', async () => {
    authorizeLearning('owner', Date.now() + 60000);
    let deliver;
    const response = withLearning(() => new Promise(resolve => { deliver = resolve; }));
    revokeLearning();
    authorizeLearning('owner', Date.now() + 60000);
    deliver('old record');
    await assert.rejects(response, /Sign in/);
    revokeLearning();
});

test('rejected credentials revoke cache access', async () => {
    authorizeLearning('owner', Date.now() + 60000);
    await assert.rejects(withLearning(() => Promise.reject(Object.assign(new Error('expired'), { code: 'unauthenticated' }))), /expired/);
    assert.throws(requireLearning, /Sign in/);
    assert.throws(() => authorizeLearning('owner', Date.now() - 1), /unavailable/);
});

test('legacy snapshots are erased without changing preferences', () => {
    const storage = {
        'myword_cache_v1:cards': 'private',
        'myword_cache_v1:phrases': 'private',
        todayViewMode: 'vertical',
        removeItem(key) { delete this[key]; }
    };
    purgeLegacyLearningCache(storage);
    assert.equal(storage['myword_cache_v1:cards'], undefined);
    assert.equal(storage['myword_cache_v1:phrases'], undefined);
    assert.equal(storage.todayViewMode, 'vertical');
});

test('external links only accept explicit HTTP or HTTPS without credentials', () => {
    for (const url of ['javascript:void(0)', 'data:text/plain,x', 'file:///tmp/x', '//example.test/x',
        'https://name:password@example.test/', 'java\nscript:void(0)', 'ftp://example.test/x', '']) {
        assert.equal(safeLearningUrl(url), null);
    }
    assert.equal(safeLearningUrl(' HTTPS://example.test/a '), 'https://example.test/a');
    assert.equal(safeLearningUrl('http://example.test/'), 'http://example.test/');
});

test('HTML text and quoted attributes escape markup and both quote types', () => {
    assert.equal(escapeHtml('<marker attr="quoted">\'&</marker>'), '&lt;marker attr=&quot;quoted&quot;&gt;&#39;&amp;&lt;/marker&gt;');
});
