import { copyFeedback, resetCopyFeedback } from './copy-feedback.js';

export function initImageViewer(article, toast) {
  const viewer = document.querySelector('#image-viewer');
  const $ = selector => viewer.querySelector(selector);
  const stage = $('#image-stage'), image = $('img'), copy = $('#image-copy');
  let source, scale, x, y, drag, fit;
  function paint() {
    const limitX = Math.max(0, (source.naturalWidth * scale - stage.clientWidth) / 2);
    const limitY = Math.max(0, (source.naturalHeight * scale - stage.clientHeight) / 2);
    x = Math.min(limitX, Math.max(-limitX, x));
    y = Math.min(limitY, Math.max(-limitY, y));
    image.style.width = source.naturalWidth * scale + 'px';
    image.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    $('output').textContent = Math.round(scale * 100) + '%';
    stage.style.cursor = limitX || limitY ? 'grab' : 'default';
  }
  function adapt() {
    fit = true;
    x = y = 0;
    scale = Math.min(1, stage.clientWidth / source.naturalWidth, stage.clientHeight / source.naturalHeight);
    paint();
  }
  function zoom(next, px = 0, py = 0) {
    fit = false;
    next = Math.min(12, Math.max(Math.min(scale, 0.1), next));
    x = px + (x - px) * next / scale;
    y = py + (y - py) * next / scale;
    scale = next;
    paint();
  }
  $('#zoom-out').onclick = () => zoom(scale / 1.25);
  $('#zoom-in').onclick = () => zoom(scale * 1.25);
  $('#zoom-fit').onclick = adapt;
  $('#zoom-actual').onclick = () => zoom(1);
  viewer.onkeydown = event => {
    if (event.ctrlKey || event.metaKey) return;
    const action = ({ '-': 'out', '=': 'in', '+': 'in', '0': 'fit', '1': 'actual' })[event.key];
    if (action) { event.preventDefault(); $('#zoom-' + action).click(); }
  };
  stage.onwheel = event => {
    event.preventDefault();
    const rect = stage.getBoundingClientRect();
    zoom(scale * (event.deltaY < 0 ? 1.15 : 1 / 1.15), event.clientX - rect.left - rect.width / 2,
      event.clientY - rect.top - rect.height / 2);
  };
  stage.onpointerdown = event => {
    if (event.button || drag) return;
    stage.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX - x, y: event.clientY - y };
  };
  stage.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    x = event.clientX - drag.x;
    y = event.clientY - drag.y;
    paint();
  };
  stage.onlostpointercapture = () => { drag = null; };
  new ResizeObserver(() => { if (viewer.open) fit ? adapt() : paint(); }).observe(stage);

  function png() {
    return new Promise((resolve, reject) => {
      if (source.naturalWidth * source.naturalHeight > 32000000) return reject(new Error('图片过大'));
      const canvas = document.createElement('canvas');
      canvas.width = source.naturalWidth;
      canvas.height = source.naturalHeight;
      canvas.getContext('2d').drawImage(source, 0, 0);
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('转换失败')), 'image/png');
    });
  }
  copy.onclick = () => copyFeedback(copy, '图片', () =>
    navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })]), toast,
    '无法复制，请检查图片尺寸、跨域限制或剪贴板权限');
  $('#image-save').onclick = () => {
    const url = new URL(source.currentSrc);
    if (url.origin !== location.origin && url.protocol !== 'data:') return toast('外部图片请右键另存为');
    const link = document.createElement('a');
    link.href = url.href;
    link.download = url.searchParams.get('path')?.split(/[/\\]/).pop() || 'image';
    link.click();
  };
  viewer.onclose = () => {
    resetCopyFeedback(copy);
    image.removeAttribute('src');
    source?.focus({ preventScroll: true });
    drag = source = null;
  };
  function show(target) {
    if (!target.naturalWidth) return toast('图片尚未加载成功');
    source = target;
    image.src = target.currentSrc;
    image.alt = target.alt;
    $('strong').textContent = (target.alt || '图片') + '　' + target.naturalWidth + ' × ' + target.naturalHeight;
    viewer.showModal();
    adapt();
  }
  return () => {
    for (const img of article.querySelectorAll('img')) {
      if (img.closest('a,button,.diagram,eq,eqn')) continue;
      img.tabIndex = 0;
      img.classList.add('zoomable');
      img.setAttribute('role', 'button');
      img.setAttribute('aria-label', '查看图片 ' + img.alt);
      img.onclick = () => show(img);
      img.onkeydown = event => {
        if (['Enter', ' '].includes(event.key)) { event.preventDefault(); show(img); }
      };
    }
  };
}
