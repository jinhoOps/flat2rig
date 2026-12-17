// Added by the app to every frame of its own windows (`cast::preview_cap`); it goes on to
// `frame_cap.js` only in the broadcast screen's preview: a sub-frame on the local engine whose
// address carries `f2rPreview=1`. OBS runs its own browser, and the other windows have no such mark.
if (window === window.top || location.protocol !== "http:" || location.hostname !== "127.0.0.1") return;
if (new URLSearchParams(location.search).get("f2rPreview") !== "1") return;
