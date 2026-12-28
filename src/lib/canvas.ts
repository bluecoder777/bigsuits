export class CanvasBlocked extends Error {}

/**
 * Whether drawings can be read back as they were drawn. LibreWolf, Tor Browser
 * and Firefox's fingerprinting protection hand back random noise instead, with
 * no error. Asked each time, as the user can allow access for the site.
 */
export function canReadCanvas(): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 8;
  const context = canvas.getContext('2d');
  if (!context) return false;
  context.fillStyle = 'rgb(200, 100, 50)';
  context.fillRect(0, 0, 8, 8);
  const { data } = context.getImageData(0, 0, 8, 8);
  // Brave shifts a few values slightly, which can't be seen and is fine.
  return data.every((value, i) => Math.abs(value - [200, 100, 50, 255][i % 4]) <= 4);
}
