export const OBS_URL = 'http://127.0.0.1:5174/';

function waitForIce(peer) {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timeout);
      peer.removeEventListener('icegatheringstatechange', check);
      if (error) reject(error);
      else resolve();
    };
    const check = () => {
      if (peer.iceGatheringState === 'complete') finish();
    };
    const timeout = setTimeout(() => finish(new Error('Local ICE gathering timed out')), 5000);
    peer.addEventListener('icegatheringstatechange', check);
  });
}

export function connectOBS({ role, track, onState, onVideo, onReplaced }) {
  const eventsURL = new URL('events', OBS_URL);
  eventsURL.searchParams.set('role', role);
  const events = new EventSource(eventsURL);
  let current;

  function clear() {
    const previous = current;
    current = undefined;
    previous?.peer.close();
    onVideo?.(null);
  }

  function close() {
    events.close();
    clear();
  }

  function fail(connection, error) {
    if (current !== connection) return;
    clear();
    console.warn('Cat Cam OBS connection:', error);
    onState?.('failed');
  }

  async function sendDescription(connection, description) {
    const { peer, client, session } = connection;
    await peer.setLocalDescription(description);
    await waitForIce(peer);
    if (current !== connection) return;
    const response = await fetch(new URL('signal', OBS_URL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role, client, session, description: peer.localDescription }),
    });
    if (!response.ok) throw new Error('The OBS bridge rejected the current session');
  }

  events.addEventListener('pair', async ({ data }) => {
    clear();
    const { client, session } = JSON.parse(data);
    if (!session) { onState?.('waiting'); return; }

    const peer = new RTCPeerConnection({ iceServers: [] });
    const connection = { peer, client, session };
    current = connection;
    onState?.('connecting');
    peer.onconnectionstatechange = () => {
      if (current !== connection) return;
      if (peer.connectionState === 'failed') fail(connection, new Error('Local peer connection failed'));
      else if (peer.connectionState === 'disconnected') onState?.('connecting');
      else if (peer.connectionState === 'connected') onState?.('connected');
    };
    peer.ontrack = ({ track: remoteTrack }) => {
      if (current === connection) onVideo?.(remoteTrack);
    };
    if (role === 'publisher') {
      try {
        peer.addTrack(track);
        await sendDescription(connection, await peer.createOffer());
      } catch (error) { fail(connection, error); }
    }
  });

  events.addEventListener('description', async ({ data }) => {
    const connection = current;
    const { session, description } = JSON.parse(data);
    if (!connection || connection.session !== session) return;
    try {
      await connection.peer.setRemoteDescription(description);
      if (role === 'receiver') await sendDescription(connection, await connection.peer.createAnswer());
    } catch (error) { fail(connection, error); }
  });

  events.addEventListener('replaced', () => {
    close();
    onReplaced?.();
  });
  events.onerror = () => {
    clear();
    onState?.('bridge');
  };
  return close;
}

const video = document.getElementById('obs-feed');
if (video) {
  let lastFrame = -Infinity;
  let frameCallback;

  function showTrack(track) {
    if (frameCallback !== undefined) video.cancelVideoFrameCallback(frameCallback);
    video.hidden = true;
    lastFrame = -Infinity;
    video.srcObject = track ? new MediaStream([track]) : null;
    if (!track) return;

    const frame = () => {
      lastFrame = performance.now();
      video.hidden = false;
      frameCallback = video.requestVideoFrameCallback(frame);
    };
    // The video must participate in layout to receive frame callbacks in OBS's Chromium.
    video.hidden = false;
    frameCallback = video.requestVideoFrameCallback(frame);
    video.play().catch((error) => console.warn('Cat Cam OBS playback:', error));
  }

  const close = connectOBS({ role: 'receiver', onVideo: showTrack });
  const watchdog = setInterval(() => {
    video.style.visibility = performance.now() - lastFrame < 3000 ? 'visible' : 'hidden';
  }, 500);
  addEventListener('pagehide', () => { clearInterval(watchdog); close(); }, { once: true });
}
