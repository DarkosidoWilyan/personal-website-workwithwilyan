import { state } from './state.js';
import { connectOBS } from '../tools/obs-output.js';
import { installOBSFrameClock } from './obs-frame-clock.js';

const toolbar = document.getElementById('toolbar');
const out = document.getElementById('out');

function addControls(renderButton, setBackgroundFrames) {
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.id = 'btn-obs';
  toggle.textContent = 'Start OBS feed';
  toggle.setAttribute('aria-pressed', 'false');
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  status.hidden = true;
  renderButton.before(toggle, status);

  const messages = {
    bridge: 'Start the OBS bridge with node tools/obs-signal.mjs.',
    waiting: 'Add http://127.0.0.1:5174/ as a Browser Source in OBS.',
    connecting: 'Connecting to OBS…',
    connected: 'Sending video to OBS.',
    failed: 'Refresh the Browser Source in OBS, or stop and restart the feed.',
  };
  let session;

  function report(message = '') {
    status.textContent = message;
    status.hidden = !message;
  }

  function stop(message) {
    if (!session) return;
    const { close, track, abort } = session;
    session = undefined;
    abort.abort();
    setBackgroundFrames(false);
    close?.();
    track.stop();
    renderButton.disabled = false;
    toggle.textContent = 'Start OBS feed';
    toggle.setAttribute('aria-pressed', 'false');
    report(message);
  }

  toggle.addEventListener('click', () => {
    if (session) { stop(); return; }
    if (state.rendering) { report('Finish rendering the video before starting the OBS feed.'); return; }
    const cameraTrack = state.video?.srcObject?.getVideoTracks()[0];
    if (cameraTrack?.readyState !== 'live') { report('Reload Cat Cam to reconnect the webcam.'); return; }

    try {
      const [track] = out.captureStream(30).getVideoTracks();
      const abort = new AbortController();
      session = { track, abort };
      track.contentHint = 'detail';
      cameraTrack.addEventListener('ended', () => stop('Webcam disconnected. Reload Cat Cam to reconnect.'), { signal: abort.signal });
      // A file picker already opened before publishing can still deliver a change event.
      const fileInput = renderButton.nextElementSibling;
      fileInput.addEventListener('change', (event) => {
        event.stopImmediatePropagation();
        fileInput.value = '';
      }, { capture: true, signal: abort.signal });
      renderButton.disabled = true;
      toggle.textContent = 'Stop OBS feed';
      toggle.setAttribute('aria-pressed', 'true');
      report('Connecting to the OBS bridge…');
      session.close = connectOBS({
        role: 'publisher', track,
        onState: (connection) => report(messages[connection]),
        onReplaced: () => stop('The OBS feed moved to another Cat Cam tab.'),
      });
      setBackgroundFrames(true);
    } catch (error) {
      stop();
      report('Could not capture the Cat Cam canvas. Reload and try again.');
      console.warn('Cat Cam OBS output:', error);
    }
  });
  addEventListener('pagehide', () => stop());
}

if (toolbar && out) {
  const setBackgroundFrames = installOBSFrameClock();
  // Render video is installed last, after Cat Cam initializes the live camera and tracking.
  const observer = new MutationObserver(() => {
    const renderButton = document.getElementById('btn-render');
    if (!renderButton) return;
    observer.disconnect();
    addControls(renderButton, setBackgroundFrames);
  });
  observer.observe(toolbar, { childList: true });
}
