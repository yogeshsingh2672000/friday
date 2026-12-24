/** The model gains nothing from more pixels than this along the long side. */
const MAX_SIDE = 1568;

/**
 * Take one picture of the window or screen the user picks, then stop sharing.
 * Browsers only allow this shortly after a click, and always show their own picker.
 */
export async function takeScreenPicture(): Promise<string> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  try {
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    // The first frame of a window that was just brought forward can be blank.
    await new Promise((r) => setTimeout(r, 300));
    const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}
