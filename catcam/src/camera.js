// Opens the webcam at 1280x720. Mirroring is applied when drawing (see main.js).
export async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Camera API unavailable. Open the page via http://localhost (or https).');
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      audio: false,
    });
  } catch (e) {
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') {
      throw new Error('Camera permission was denied. Allow camera access in your browser and reload.');
    }
    if (e.name === 'NotFoundError') throw new Error('No camera found.');
    throw new Error('Could not start the camera: ' + e.message);
  }
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();
  return video;
}
