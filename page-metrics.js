// ===== X Buddy — Page-Context Metrics Helper =====
// Runs in the page's MAIN world (see manifest.json). React's fiber properties
// live on the page-world wrappers of DOM nodes and are not visible from the
// isolated content-script world, so content.js cannot read them directly.
//
// This helper answers window.postMessage requests from content.js with the
// follower / following / comment / like / repost counts X already loaded for a
// post. It never uses chrome.* APIs, storage, or the network, and it only ever
// sends numbers back. The page can observe or spoof these replies; the only
// effect is a CSS class on the page's own posts, so no privileged data is
// exposed.

(function () {
  'use strict';

  const CHANNEL = 'xb-buddy-metrics';
  const REQUEST_ATTR = 'data-xb-metrics-req';
  const TOKEN_PATTERN = /^[a-z0-9-]{8,64}$/i;
  const MAX_FIBER_DEPTH = 60;
  const MAX_HOOK_DEPTH = 15;
  const MAX_UNWRAP_DEPTH = 3;
  const DEBUG = false;

  function debug(...args) {
    if (DEBUG) console.log('[X Buddy page]', ...args);
  }

  function toCount(value) {
    if (value == null || value === '' || typeof value === 'boolean') return null;
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(num) || num < 0) return null;
    return Math.round(num);
  }

  function toBool(value) {
    return typeof value === 'boolean' ? value : null;
  }

  function hasAnyMetric(metrics) {
    if (!metrics) return false;
    return metrics.followers != null
      || metrics.following != null
      || metrics.followsYou != null
      || metrics.youFollow != null
      || metrics.comments != null
      || metrics.likes != null
      || metrics.reposts != null;
  }

  // Timeline items can wrap the tweet in TweetWithVisibilityResults, and some
  // components pass tweet_results / result wrappers instead of the tweet.
  function unwrapTweet(value) {
    let tweet = value;

    for (let i = 0; i < MAX_UNWRAP_DEPTH && tweet && typeof tweet === 'object'; i++) {
      if (tweet.__typename === 'TweetWithVisibilityResults' && tweet.tweet) {
        tweet = tweet.tweet;
        continue;
      }
      if (tweet.legacy && typeof tweet.legacy === 'object') return tweet;
      if (tweet.tweet && typeof tweet.tweet === 'object') {
        tweet = tweet.tweet;
        continue;
      }
      if (tweet.result && typeof tweet.result === 'object') {
        tweet = tweet.result;
        continue;
      }
      break;
    }

    return null;
  }

  function findTweetFromProps(props) {
    if (!props || typeof props !== 'object') return null;

    const candidates = [
      props.tweet,
      props.tweetResults,
      props.entry?.content?.itemContent?.tweet_results?.result,
      props.itemContent?.tweet_results?.result,
    ];

    for (const candidate of candidates) {
      const tweet = unwrapTweet(candidate);
      if (tweet) return tweet;
    }

    return null;
  }

  function findRelayTweetId(props) {
    if (!props || typeof props !== 'object') return null;

    const candidates = [
      props.tweet?.__id,
      props.tweet?.hotkeys?.__id,
      props.tweetResults?.result?.__id,
      props.timelineTweet?.tweet_results?.result?.__id,
    ];

    for (const id of candidates) {
      if (typeof id === 'string' && id) return id;
    }

    return null;
  }

  function findRelayEnvironmentOnFiber(fiber) {
    const val = fiber?.memoizedProps?.value;
    if (val && typeof val === 'object') {
      if (typeof val.getStore === 'function') return val;
      if (val.environment && typeof val.environment.getStore === 'function') {
        return val.environment;
      }
    }

    let state = fiber?.memoizedState;
    for (let depth = 0; state && depth < MAX_HOOK_DEPTH; depth++, state = state.next) {
      const mv = state.memoizedState;
      if (!mv || typeof mv !== 'object') continue;
      if (typeof mv.getStore === 'function') return mv;
      if (mv.environment && typeof mv.environment.getStore === 'function') {
        return mv.environment;
      }
    }

    return null;
  }

  function readRelayMetricsFromFiber(startFiber) {
    let env = null;
    let tweetId = null;

    for (let depth = 0, fiber = startFiber; fiber && depth < MAX_FIBER_DEPTH; depth++, fiber = fiber.return) {
      if (!tweetId) {
        tweetId = findRelayTweetId(fiber.memoizedProps) || findRelayTweetId(fiber.pendingProps);
      }
      if (!env) {
        env = findRelayEnvironmentOnFiber(fiber);
      }
      if (env && tweetId) break;
    }

    if (!env || !tweetId) return null;

    const source = env.getStore?.()?.getSource?.();
    if (!source || typeof source.get !== 'function') return null;

    const deref = (value) => (
      value && typeof value === 'object' && typeof value.__ref === 'string'
        ? source.get(value.__ref)
        : value
    );

    let rec = source.get(tweetId);
    for (let i = 0; i < MAX_UNWRAP_DEPTH && rec && typeof rec === 'object'; i++) {
      if (rec.__typename === 'TweetWithVisibilityResults' && rec.tweet) {
        rec = deref(rec.tweet);
        continue;
      }
      const leg = deref(rec.legacy);
      const rt = deref(deref(leg?.retweeted_status_results)?.result);
      if (rt && typeof rt === 'object') {
        rec = rt;
        continue;
      }
      break;
    }

    if (!rec || typeof rec !== 'object') return null;

    const counts = deref(rec.counts) || {};
    const legacy = deref(rec.legacy) || {};
    const user = deref(deref(deref(rec.core)?.user_results)?.result);
    const relCounts = deref(user?.relationship_counts) || {};
    const relPersp = deref(user?.relationship_perspectives) || {};
    const userLegacy = deref(user?.legacy) || {};

    const metrics = {
      followers: toCount(relCounts.followers ?? userLegacy.followers_count),
      following: toCount(relCounts.following ?? userLegacy.friends_count),
      followsYou: toBool(user?.is_followed_by ?? relPersp.followed_by ?? userLegacy.followed_by),
      youFollow: toBool(user?.is_following ?? relPersp.following ?? userLegacy.following),
      comments: toCount(counts.reply_count ?? legacy.reply_count),
      likes: toCount(counts.favorite_count ?? legacy.favorite_count),
      reposts: toCount(counts.retweet_count ?? legacy.retweet_count),
    };

    return hasAnyMetric(metrics) ? metrics : null;
  }

  function readClassicMetricsFromFiber(startFiber) {
    for (let depth = 0, fiber = startFiber; fiber && depth < MAX_FIBER_DEPTH; depth++, fiber = fiber.return) {
      const tweet = findTweetFromProps(fiber.memoizedProps)
        || findTweetFromProps(fiber.pendingProps);
      if (!tweet) continue;

      const legacy = tweet.legacy || {};
      const user = tweet.core?.user_results?.result;
      const userLegacy = user?.legacy || user?.result?.legacy || {};

      const metrics = {
        followers: toCount(userLegacy.followers_count),
        following: toCount(userLegacy.friends_count),
        followsYou: toBool(userLegacy.followed_by),
        youFollow: toBool(userLegacy.following),
        comments: toCount(legacy.reply_count),
        likes: toCount(legacy.favorite_count),
        reposts: toCount(legacy.retweet_count),
      };

      if (hasAnyMetric(metrics)) return metrics;
    }

    return null;
  }

  function getFiber(node) {
    if (!node) return null;
    const fiberKey = Object.keys(node).find(
      (key) => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$')
    );
    return fiberKey ? node[fiberKey] : null;
  }

  function readMetricsFromNode(node) {
    const fiber = getFiber(node);
    if (!fiber) return null;
    return readRelayMetricsFromFiber(fiber) || readClassicMetricsFromFiber(fiber);
  }

  function readMetrics(node) {
    if (!node) return null;

    try {
      const direct = readMetricsFromNode(node);
      if (direct) return direct;

      if (typeof node.querySelector === 'function') {
        const innerArticle = node.querySelector('article');
        if (innerArticle && innerArticle !== node) {
          return readMetricsFromNode(innerArticle);
        }
      }
    } catch (err) {
      debug('Could not read tweet metrics', err);
    }

    return null;
  }

  function onMessage(event) {
    if (event.source && event.source !== window) return;

    const data = event.data;
    if (!data || data.channel !== CHANNEL || data.type !== 'request') return;

    const token = typeof data.token === 'string' ? data.token : '';
    if (!TOKEN_PATTERN.test(token)) return;

    const node = document.querySelector(`[${REQUEST_ATTR}="${token}"]`);
    if (!node) {
      debug('No element for token', token);
      return;
    }

    const article = node.closest('[role="article"], article') || node;
    const metrics = readMetrics(article);
    debug('Metrics', token, metrics);

    window.postMessage(
      { channel: CHANNEL, type: 'result', token, metrics },
      window.location.origin
    );
  }

  window.addEventListener('message', onMessage);
})();
