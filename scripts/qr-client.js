const QRCode = require('qrcode');

window.generationLiaisonQRCode = {
  toDataURL: (value, options) => QRCode.toDataURL(value, options)
};
