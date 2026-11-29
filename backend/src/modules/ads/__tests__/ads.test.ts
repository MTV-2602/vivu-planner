import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Ad, parseAdImage, selectAds, validateAd } from '../ads.helpers';

const input = {
  title: '  Ưu đãi cuối tuần  ',
  description: '',
  image_url: 'https://example.com/banner.png',
  target_url: 'https://example.com/offers',
  targets: { trips_top: 'medium', feed_left: 'large', feed_right: 'small' },
  mode: 'random',
  enabled: true,
  redisplay_minutes: 15,
  starts_at: '2026-12-01T08:00',
  ends_at: '2026-12-01 09:00',
};

const ad: Ad = {
  id: 'default',
  created_at: '2026-11-28T00:00:00Z',
  title: 'Ưu đãi cuối tuần',
  description: null,
  image_url: null,
  target_url: null,
  targets: { trips_top: 'medium' },
  mode: 'random',
  enabled: true,
  redisplay_minutes: 15,
  starts_at: null,
  ends_at: null,
};

test('normalizes ad content and converts Vietnam civil time to UTC', () => {
  assert.deepEqual(validateAd(input), { value: {
    ...input,
    title: 'Ưu đãi cuối tuần',
    description: null,
    targets: { trips_top: 'medium', feed_left: 'medium', feed_right: 'medium' },
    starts_at: '2026-12-01T01:00:00.000Z',
    ends_at: '2026-12-01T02:00:00.000Z',
  } });
  const unscheduled = validateAd({ ...input, image_url: '', target_url: null, starts_at: '', ends_at: null });
  assert.ok('value' in unscheduled);
  assert.equal(unscheduled.value.starts_at, null);
  assert.equal(unscheduled.value.ends_at, null);
  assert.equal(unscheduled.value.image_url, null);
});

test('rejects invalid windows, placements, and unsafe links', () => {
  for (const patch of [
    { starts_at: '2026-02-30T08:00' }, { starts_at: '2026-12-01T24:00' },
    { ends_at: '2026-12-01T08:00' }, { ends_at: '2026-11-30T08:00' },
    { target_url: 'javascript:alert(1)' }, { image_url: 'http://example.com/image.png' },
    { image_url: 'https://username:password@example.com/image.png' },
    { targets: {} }, { targets: { feed_top: 'medium' } }, { targets: { trips_left: 'giant' } },
    { mode: 'unknown' }, { enabled: 'true' }, { redisplay_minutes: 0 }, { redisplay_minutes: 1441 },
  ]) {
    assert.ok('error' in validateAd({ ...input, ...patch }), JSON.stringify(patch));
  }
});

test('picks independently per placement and excludes other pages, disabled ads and drafts', () => {
  const ads: Ad[] = [
    { ...ad, id: 'random-first' }, { ...ad, id: 'random-second' },
    { ...ad, id: 'left', targets: { trips_left: 'medium' } },
    { ...ad, id: 'wrong-page', mode: 'fixed', targets: { feed_right: 'medium' } },
    { ...ad, id: 'disabled', mode: 'fixed', enabled: false },
    { ...ad, id: 'draft', mode: 'fixed', enabled: false, starts_at: '2026-12-01T00:00:01Z' },
  ];
  const now = Date.parse('2026-12-01T00:00:00Z');
  const first = selectAds(ads, 'trips', now, () => 0);
  const second = selectAds(ads, 'trips', now, () => 0.99);
  assert.equal(first.placements.top?.id, 'random-first');
  assert.equal(second.placements.top?.id, 'random-second');
  assert.deepEqual(first.alternatives.top?.map(ad => ad.id), ['random-second']);
  assert.equal(first.placements.left?.id, 'left');
  assert.equal(first.placements.right, undefined);
  assert.equal(first.refreshAfterMs, 60_000);
  assert.deepEqual(Object.keys(first.placements.top ?? {}).sort(), [
    'can_click', 'description', 'id', 'image_url', 'mode', 'redisplay_minutes', 'size', 'title',
  ]);
});

test('the same ad serves independently at each selected position and uses the configured size', () => {
  const ads: Ad[] = [{
    ...ad,
    targets: { feed_left: 'large', feed_right: 'small', trips_right: 'medium' },
    target_url: 'https://example.com/offers',
    redisplay_minutes: 5,
  }];
  const feed = selectAds(ads, 'feed', 0).placements;
  assert.equal(feed.top, undefined);
  assert.equal(feed.left?.id, ad.id);
  assert.equal(feed.left?.size, 'large');
  assert.equal(feed.right?.id, ad.id);
  assert.equal(feed.right?.size, 'small');
  assert.equal(feed.right?.redisplay_minutes, 5);
  assert.equal(feed.right?.can_click, true);
  assert.deepEqual(Object.keys(selectAds(ads, 'trips', 0).placements), ['right']);
});

test('detects raster image content and rejects malformed, active, or oversized uploads', () => {
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR14AAAAASUVORK5CYII=';
  assert.equal(parseAdImage(`data:image/png;base64,${data}`)?.contentType, 'image/png');
  assert.equal(parseAdImage(`data:image/jpeg;base64,${data}`)?.contentType, 'image/png');
  assert.equal(parseAdImage('data:image/svg+xml;base64,PHN2Zz4='), null);
  assert.equal(parseAdImage('data:image/png;base64,not-valid!!!!'), null);
  assert.equal(parseAdImage(`data:image/png;base64,${'A'.repeat(4 * 1024 * 1024 + 4)}`), null);
});

test('activates at the start, expires at the end, and prefers the most recently scheduled fixed ad', () => {
  const start = Date.parse('2026-12-01T01:00:00Z');
  const end = Date.parse('2026-12-01T02:00:00Z');
  const fixed: Ad = { ...ad, mode: 'fixed', starts_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString() };
  const ads: Ad[] = [
    ad,
    { ...ad, id: 'always-fixed', mode: 'fixed' },
    { ...fixed, id: 'earlier-start', starts_at: new Date(start - 120_000).toISOString() },
    { ...fixed, id: 'older-fixed' },
    { ...fixed, id: 'newer-fixed', created_at: '2026-11-29T00:00:00Z' },
  ];
  const beforeStart = selectAds(ads, 'trips', start - 15_000);
  assert.equal(beforeStart.placements.top?.id, 'earlier-start');
  assert.equal(beforeStart.refreshAfterMs, 15_000);
  assert.equal(selectAds(ads, 'trips', start).placements.top?.id, 'newer-fixed');
  assert.equal(selectAds(ads, 'trips', end).placements.top?.id, 'always-fixed');
  assert.equal(selectAds([ad, fixed], 'trips', end).placements.top?.id, ad.id);
});
