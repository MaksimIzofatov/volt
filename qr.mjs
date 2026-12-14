import { resolveQr } from './station-data.mjs';

let decoderPromise;

function loadDecoder() {
  if (!decoderPromise) {
    decoderPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL('./assets/vendor/jsQR.js', import.meta.url).href;
      script.onload = () => typeof window.jsQR === 'function' ? resolve(window.jsQR) : reject(new Error('QR decoder unavailable'));
      script.onerror = () => { script.remove(); reject(new Error('QR decoder unavailable')); };
      document.head.append(script);
    }).catch((error) => {
      decoderPromise = null;
      throw error;
    });
  }
  return decoderPromise;
}

export function setupScanner(getData) {
  const dialog = document.querySelector('#scan-dialog');
  const videoWrap = document.querySelector('#video-wrap');
  const video = document.querySelector('#qr-video');
  const feedback = document.querySelector('#scan-status');
  const link = document.querySelector('#scan-malanka');
  const fileInput = document.querySelector('#qr-photo');
  const valueInput = document.querySelector('#qr-value');
  const cameraButton = document.querySelector('#start-camera');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  let stream;
  let frameTimer;
  let operation = 0;

  function setFeedback(message = '') {
    feedback.textContent = message;
    feedback.hidden = !message;
    link.hidden = true;
  }

  function stopCamera() {
    operation++;
    clearTimeout(frameTimer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
    video.pause();
    video.srcObject = null;
    videoWrap.hidden = true;
    cameraButton.disabled = false;
  }

  function showResult(value) {
    stopCamera();
    const { inventory, config } = getData();
    const result = resolveQr(value, inventory, config);
    const match = result.station ? `${result.station.name} · коннектор ${result.connector.id}. ` : '';
    const messages = {
      connector: 'Коннектор найден. Продолжите в Malanka.',
      station: 'Откройте станцию в Malanka и выберите нужный коннектор.',
      operator: 'QR содержит ссылку Malanka. Проверьте номер коннектора после перехода.',
      map: 'Для этого кода доступна общая карта Malanka. Выберите станцию вручную или повторите сканирование в Malanka New.',
    };
    setFeedback(match + messages[result.target]);
    link.href = result.url;
    link.hidden = false;
  }

  function decode(image, width, height, decoder, maxSide) {
    if (!context || !width || !height) return null;
    const scale = Math.min(1, maxSide / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const frame = context.getImageData(0, 0, canvas.width, canvas.height);
    return decoder(frame.data, frame.width, frame.height)?.data?.trim() || null;
  }

  async function startCamera() {
    stopCamera();
    setFeedback();
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setFeedback('Камера доступна по HTTPS в поддерживаемом браузере. Можно выбрать фото или вставить код.');
      return;
    }
    cameraButton.disabled = true;
    const currentOperation = operation;
    try {
      const decoder = await loadDecoder();
      if (currentOperation !== operation) return;
      const camera = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
      if (!dialog.open || currentOperation !== operation) {
        camera.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = camera;
      video.srcObject = camera;
      await video.play();
      if (currentOperation !== operation) return;
      videoWrap.hidden = false;

      function scanFrame() {
        if (currentOperation !== operation || !dialog.open) return;
        try {
          const value = video.readyState >= 2 ? decode(video, video.videoWidth, video.videoHeight, decoder, 900) : null;
          if (value) showResult(value);
          else frameTimer = setTimeout(scanFrame, 240);
        } catch {
          stopCamera();
          setFeedback('Кадр с камеры прочитать не удалось. Попробуйте выбрать фото.');
        }
      }
      scanFrame();
    } catch (error) {
      if (currentOperation !== operation) return;
      stopCamera();
      setFeedback(error.name === 'NotAllowedError'
        ? 'Разрешите доступ к камере в настройках браузера или выберите фото.'
        : 'Камера сейчас недоступна. Можно выбрать фото или вставить код.');
    }
  }

  async function readPhoto(file) {
    if (!file) return;
    stopCamera();
    const currentOperation = operation;
    setFeedback('Читаем QR на фото…');
    const fileUrl = URL.createObjectURL(file);
    try {
      const image = new Image();
      const loaded = new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
      });
      image.src = fileUrl;
      const [decoder] = await Promise.all([loadDecoder(), loaded]);
      if (currentOperation !== operation || !dialog.open) return;
      const value = decode(image, image.naturalWidth, image.naturalHeight, decoder, 1700);
      if (value) showResult(value);
      else setFeedback('QR-код на фото не найден. Попробуйте снимок крупнее.');
    } catch {
      if (currentOperation === operation) setFeedback('Фотография не открылась. Попробуйте другой файл.');
    } finally {
      URL.revokeObjectURL(fileUrl);
    }
  }

  document.querySelectorAll('[data-scan]').forEach((button) => button.addEventListener('click', () => {
    setFeedback();
    valueInput.value = '';
    dialog.showModal();
  }));
  cameraButton.addEventListener('click', startCamera);
  document.querySelector('#choose-photo').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    readPhoto(fileInput.files[0]);
    fileInput.value = '';
  });
  document.querySelector('#qr-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (valueInput.value.trim()) showResult(valueInput.value);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && (stream || cameraButton.disabled)) stopCamera();
  });
  window.addEventListener('pagehide', stopCamera);
  dialog.addEventListener('close', stopCamera);
}
