'use strict';

const ADSENSE_CLIENT = 'ca-pub-0597328941133117';
const ADSENSE_ORIGIN = 'https://generation-liaison.fr';
const ADSENSE_SLOTS = Object.freeze({
  afterSearch: '8678334580',
  betweenAgendas: '6377448180',
  afterAgendas: '7814332131',
  results: '9957600547'
});

function createAdsenseManager({ window, document, location }) {
  let state = 'idle';
  const pendingAds = [];

  function restorePlaceholder(ad) {
    ad.element.remove();
    ad.placeholder.hidden = false;
  }

  function requestAd(ad) {
    try {
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    } catch (error) {
      console.error('Impossible d’initialiser un emplacement AdSense.', error);
      restorePlaceholder(ad);
    }
  }

  function loadScript() {
    const script = document.createElement('script');
    script.async = true;
    script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`;
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      state = 'loaded';
      for (const ad of pendingAds.splice(0)) {
        if (ad.element.isConnected) requestAd(ad);
      }
    };
    script.onerror = error => {
      state = 'failed';
      console.error('Impossible de charger le script Google AdSense.', error);
      for (const ad of pendingAds.splice(0)) {
        if (ad.element.isConnected) restorePlaceholder(ad);
      }
    };
    state = 'loading';
    document.head.append(script);
  }

  function mount(container, slotId) {
    if (location.origin !== ADSENSE_ORIGIN || !container || state === 'failed') return false;
    const placeholder = container.querySelector('.ad-slot-placeholder');
    if (!placeholder) return false;

    const element = document.createElement('ins');
    element.className = 'adsbygoogle';
    element.style.display = 'block';
    element.setAttribute('data-ad-client', ADSENSE_CLIENT);
    element.setAttribute('data-ad-slot', slotId);
    element.setAttribute('data-ad-format', 'auto');
    element.setAttribute('data-full-width-responsive', 'true');
    placeholder.hidden = true;
    container.append(element);
    const ad = { element, placeholder };

    if (state === 'loaded') {
      if (element.isConnected) requestAd(ad);
      return true;
    }

    // The results list can be replaced while the asynchronous script loads.
    for (let index = pendingAds.length - 1; index >= 0; index--) {
      if (!pendingAds[index].element.isConnected) pendingAds.splice(index, 1);
    }
    pendingAds.push(ad);
    if (state === 'idle') loadScript();
    return true;
  }

  return { mount };
}

module.exports = { ADSENSE_SLOTS, createAdsenseManager };
