// 适配器只负责不同网站的数据入口/容器；时间轴和字幕处理统一复用。
globalThis.LightSubtitleAdapters = (() => {
  const profiles = [];
  function register(profile) { profiles.push(profile); }
  function nativeCaption(video) {
    const track = Array.from(video?.textTracks || []).find(track => ['subtitles', 'captions'].includes(track.kind) && track.mode === 'showing' && track.activeCues?.length);
    return track ? Array.from(track.activeCues).map(cue => cue.text).join(' ').trim() : '';
  }
  function nativeCues(video) {
    const track = Array.from(video?.textTracks || []).find(track => ['subtitles', 'captions'].includes(track.kind) && track.mode === 'showing' && track.cues?.length);
    return track ? SuiyiCaptions.normalize(Array.from(track.cues).map(cue => ({ start: cue.startTime, end: cue.endTime, text: cue.text }))) : [];
  }
  function lessonIdentity(url) {
    const match = new URL(url).pathname.match(/^\/courses\/([^/]+)\/lesson\/([^/]+)(?:\/|$)/);
    return match ? { course: decodeURIComponent(match[1]), lesson: decodeURIComponent(match[2]) } : null;
  }
  function extractLesson(data, url) {
    const identity = lessonIdentity(url), props = data?.props?.pageProps;
    if (!identity || props?.courseName !== identity.course || props?.lessonId !== identity.lesson) return [];
    const queries = props.trpcState?.json?.queries || props.trpcState?.queries || [];
    const query = queries.find(item => item.queryKey?.[0]?.includes('getLessonVideoSubtitle') && String(item.queryKey?.[1]?.input?.videoId) === String(props.videoId));
    const captions = query?.state?.data?.captions;
    return Array.isArray(captions) ? SuiyiCaptions.normalize(captions.map(cue => ({ start: cue.startInSeconds, end: cue.endInSeconds, text: cue.text }))) : [];
  }
  function nextFlightText(document) {
    const marker = 'self.__next_f.push(';
    let output = '';
    for (const script of document.querySelectorAll('script:not([src])')) {
      const source = script.textContent || '';
      let offset = 0;
      while (source.indexOf(marker, offset) >= 0) {
        const start = source.indexOf('[', source.indexOf(marker, offset) + marker.length);
        if (start < 0) break;
        let depth = 0, end = 0, quoted = false, escaped = false;
        for (let i = start; i < source.length; i++) {
          const char = source[i];
          if (quoted) {
            if (escaped) escaped = false;
            else if (char === '\\') escaped = true;
            else if (char === '"') quoted = false;
          } else if (char === '"') quoted = true;
          else if (char === '[') depth++;
          else if (char === ']' && --depth === 0) { end = i + 1; break; }
        }
        if (!end) break;
        try {
          const value = JSON.parse(source.slice(start, end));
          if (Array.isArray(value) && typeof value[1] === 'string') output += value[1];
        } catch { /* Ignore unrelated inline scripts. */ }
        offset = end;
      }
    }
    return output;
  }
  function extractFlightLesson(text, url) {
    const identity = lessonIdentity(url);
    if (!identity || !text.includes(`"slug":"${identity.course}"`)) return [];
    const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const lesson = new RegExp(`"slug":"${escape(identity.lesson)}","name":"(?:\\\\.|[^"\\\\])*","type":"video","videoId":(\\d+)`).exec(text);
    if (!lesson) return [];
    const queryKey = `"queryKey":[["video","captionById"],{"input":{"videoId":${lesson[1]}}`;
    let offset = 0;
    while ((offset = text.indexOf(queryKey, offset)) >= 0) {
      const marker = text.lastIndexOf('"captions":', offset);
      const start = marker < 0 ? -1 : text.indexOf('[', marker + 11);
      if (start >= 0) {
        let depth = 0, end = 0, quoted = false, escaped = false;
        for (let i = start; i < text.length; i++) {
          const char = text[i];
          if (quoted) {
            if (escaped) escaped = false;
            else if (char === '\\') escaped = true;
            else if (char === '"') quoted = false;
          } else if (char === '"') quoted = true;
          else if (char === '[') depth++;
          else if (char === ']' && --depth === 0) { end = i + 1; break; }
        }
        if (end > start && end < offset && offset - end < 20000) {
          try {
            const captions = JSON.parse(text.slice(start, end));
            return SuiyiCaptions.normalize(captions.map(cue => ({ start: cue.startInSeconds, end: cue.endInSeconds, text: cue.text })));
          } catch { return []; }
        }
      }
      offset += queryKey.length;
    }
    return [];
  }
  register({
    id: 'deeplearning', matches: location => ['learn.deeplearning.ai', 'www.deeplearning.ai'].includes(location.hostname),
    fullTranscript: true,
    language: 'en',
    metadata(document) {
      try {
        const props = JSON.parse(document.querySelector('#__NEXT_DATA__').textContent).props.pageProps;
        const query = props.trpcState.json.queries.find(query => query.queryKey?.[0]?.includes('getCourseBySlug'));
        return { title: query?.state?.data?.lessons?.[props.lessonId]?.name || document.title };
      } catch { return {}; }
    },
    supports: location => !!lessonIdentity(location.href),
    container: video => video.closest('.lesson-video-player'),
    async load({ document, url, signal, fetchPage }) {
      const extract = doc => {
        try {
          const legacy = extractLesson(JSON.parse(doc.querySelector('#__NEXT_DATA__')?.textContent || 'null'), url);
          return legacy.length ? legacy : extractFlightLesson(nextFlightText(doc), url);
        } catch { return []; }
      };
      const initial = extract(document);
      if (initial.length) return initial;
      const response = await fetchPage(url, { credentials: 'same-origin', signal });
      if (!response.ok) throw new Error('字幕加载失败');
      return extract(new DOMParser().parseFromString(await response.text(), 'text/html'));
    }
  });
  register({
    id: 'youtube', matches: location => location.hostname === 'www.youtube.com',
    fullTranscript: true,
    load: options => SuiyiYouTube.load(options),
    subscribe: callback => SuiyiYouTube.subscribe(callback),
    supports: location => location.pathname.startsWith('/watch'),
    container: video => video.closest('#movie_player'),
    liveText: document => Array.from(document.querySelectorAll('.ytp-caption-window-container .ytp-caption-segment')).map(el => el.textContent).join(' ').replace(/\s+/g, ' ').trim()
  });

  function create(document, location, fetchPage = fetch) {
    const profile = profiles.find(profile => profile.matches(location)) || { id: 'native' };
    let raw = [], controller, state = 'idle', cacheKey = '', cached = [], language = 'und', complete = false, sourceUrl = '';
    function update(next) {
      const cues = SuiyiCaptions.normalize(Array.isArray(next) ? next : next?.cues || []);
      if (!cues.length) return;
      raw = cues; cacheKey = '';
      language = next?.language || profile.language || 'und';
      complete = Array.isArray(next) ? !!profile.fullTranscript : next?.completeness === 'full';
      state = 'ready';
    }
    profile.subscribe?.(next => { if (sourceUrl === location.href) update(next); });
    function timeline(video) {
      const native = nativeCues(video);
      const cues = raw.length && profile.fullTranscript ? raw : native.length ? native : raw;
      // 完整轨道是稳定快照，不要每 200ms 序列化整部影片的字幕。
      const key = cues === raw ? raw : JSON.stringify(cues);
      if (key !== cacheKey) { cacheKey = key; cached = SuiyiCaptions.groupSentences(cues); }
      return { raw: cues, sentences: cached };
    }
    const live = video => nativeCaption(video) || profile.liveText?.(document, video) || '';
    function frame(video) {
      const data = timeline(video), time = video.currentTime;
      const active = SuiyiCaptions.at(data.sentences, time);
      const window = active.length ? { start: active[0].start, end: active.at(-1).end, text: active.map(cue => cue.text).join(' ') } : null;
      return {
        window, hasTimeline: data.raw.length > 0,
        text: window?.text || live(video),
        displayText: SuiyiCaptions.displayOriginal(data.raw, data.sentences, time) || live(video),
        upcoming: data.sentences.filter(cue => cue.end > time && cue.start <= time + 30).slice(0, 5).map(cue => cue.text)
      };
    }
    return {
      id: profile.id,
      get state() { return state; },
      reset() { controller?.abort(); sourceUrl = ''; raw = []; cacheKey = ''; cached = []; language = 'und'; complete = false; state = 'idle'; },
      async load(url) {
        controller?.abort(); const current = controller = new AbortController(); sourceUrl = url;
        raw = []; cacheKey = ''; language = 'und'; complete = false; state = 'loading';
        try {
          const next = profile.load ? await profile.load({ document, url, signal: current.signal, fetchPage }) : [];
          if (current.signal.aborted) return;
          update(next);
          state = profile.load && !raw.length ? 'missing' : 'ready';
        } catch { if (!current.signal.aborted) state = 'error'; }
      },
      video() {
        // 标准 HTML5 视频优先；选择实际占画面最大的播放器，避免误选隐藏预览。
        const videos = Array.from(document.querySelectorAll('video'));
        return videos.sort((a, b) => (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight))[0] || null;
      },
      container(video) {
        if (!video) return null;
        const full = document.fullscreenElement;
        if (full && full !== video && full.contains(video)) return full;
        return profile.container?.(video) || video.closest('media-player, [data-media-player], .video-js, .plyr') || video.parentElement;
      },
      frame,
      transcript(video) {
        const data = timeline(video);
        const track = Array.from(video.textTracks || []).find(track => ['subtitles', 'captions'].includes(track.kind) && track.mode === 'showing');
        const loadedTrack = Array.from(video.querySelectorAll?.('track') || []).some(element => element.track === track && element.readyState === 2);
        const fromProvided = data.raw === raw && raw.length && profile.fullTranscript;
        return { cues: data.raw, sentences: data.sentences, language: fromProvided ? language : track?.language || 'und', completeness: data.raw.length && (loadedTrack || (fromProvided && complete)) ? 'full' : 'partial' };
      },
      metadata() {
        const extra = profile.metadata?.(document, location) || {};
        return { url: location.href, ...extra, title: extra.title || document.title || '未命名视频' };
      },
      window: video => frame(video).window,
      hasTimeline: video => frame(video).hasTimeline,
      caption: video => frame(video).text,
      displayCaption: video => frame(video).displayText,
      upcoming: video => frame(video).upcoming,
      supported() { return profile.supports ? profile.supports(location) : true; }
    };
  }
  return { create, register, extractLesson, extractFlightLesson, nextFlightText, nativeCaption, captionAt: SuiyiCaptions.textAt, groupSentences: SuiyiCaptions.groupSentences };
})();
