/**
 * 内置视频壁纸播放器：从 ?src= 读取视频地址，静音循环铺满全屏。
 * 视频加载失败时展示提示（不弹窗、不打断用户）。
 */

const video = document.getElementById('wallpaper-video');
const errorTip = document.getElementById('error-tip');

const params = new URLSearchParams(window.location.search);
const src = params.get('src') || '';

if (src) {
  video.src = src;
  // 自动播放失败（极少数非静音策略场景）时静默重试。
  video.play().catch(() => {
    const retry = () => video.play().catch(() => { });
    window.addEventListener('pointerdown', retry, { once: true });
  });
} else {
  errorTip.style.display = 'flex';
}

video.addEventListener('error', () => {
  errorTip.style.display = 'flex';
});
