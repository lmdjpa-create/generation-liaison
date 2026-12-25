import { Geolocation } from '@capacitor/geolocation';
import { registerPlugin } from '@capacitor/core';

window.GenerationLiaisonGeolocation = Geolocation;
window.GenerationLiaisonLostPersonPermission = registerPlugin('LostPersonPermission');
window.GenerationLiaisonLostPersonGrantRecovery = registerPlugin('LostPersonGrantRecovery');
