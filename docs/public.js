"use strict";
(() => {
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };

  // agenda-independant/periodes.js
  var require_periodes = __commonJS({
    "agenda-independant/periodes.js"(exports, module) {
      "use strict";
      (function(root) {
        function validDate(value) {
          if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
          const date = /* @__PURE__ */ new Date(`${value}T00:00:00Z`);
          return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
        }
        function parsePeriods(value) {
          const ranges = [];
          let unknown = false;
          for (const period of value.split("|")) {
            const match = period.match(/^(\d{4}-\d{2}-\d{2})<->(\d{4}-\d{2}-\d{2})$/u);
            if (!match || !validDate(match[1]) || !validDate(match[2]) || match[1] > match[2]) {
              unknown = true;
            } else {
              ranges.push([match[1], match[2]]);
            }
          }
          return { ranges, unknown };
        }
        function periodDay(value) {
          const { ranges, unknown } = parsePeriods(value);
          return !unknown && ranges.length === 1 && ranges[0][0] === ranges[0][1] ? ranges[0][0] : "";
        }
        function formatPeriods(value) {
          return value.split("|").map((period) => {
            const { ranges, unknown } = parsePeriods(period);
            if (unknown) return `${period} (à vérifier)`;
            const [from, to] = ranges[0];
            const start = from.split("-").reverse().join("/");
            const end = to.split("-").reverse().join("/");
            return start === end ? start : `${start} au ${end}`;
          }).join(" ; ");
        }
        function boundsDay(start, end) {
          if (!/^\d{4}-\d{2}-\d{2}(?:$|T)/u.test(start) || !/^\d{4}-\d{2}-\d{2}(?:$|T)/u.test(end)) return "";
          const day = start.slice(0, 10);
          if (!validDate(day) || day !== end.slice(0, 10)) return "";
          if (start.slice(11, 13) === "24" || end.slice(11, 13) === "24") return "";
          const startTime = Date.parse(start);
          const endTime = Date.parse(end);
          if (Number.isNaN(startTime) || Number.isNaN(endTime)) return "";
          if (start.length > 10 && end.length > 10 && startTime > endTime) return "";
          return day;
        }
        function groupByDay(items, getDay) {
          const groups = /* @__PURE__ */ new Map();
          for (const item of items) {
            const day = getDay(item);
            if (!groups.has(day)) groups.set(day, []);
            groups.get(day).push(item);
          }
          return [...groups].sort(([a], [b]) => a === b ? 0 : !a ? 1 : !b ? -1 : a.localeCompare(b));
        }
        function groupEventsByPeriod(items, start, end, filtering) {
          const entries = [];
          for (const item of items) {
            const { ranges, unknown } = parsePeriods(item.periodes);
            const days = /* @__PURE__ */ new Set();
            let uncertain = !filtering && unknown;
            for (const [from, to] of ranges) {
              if (start && to < start || end && from > end) continue;
              if (from === to) days.add(from);
              else uncertain = true;
            }
            for (const day of days) entries.push({ day, item });
            if (uncertain) entries.push({ day: "", item });
          }
          return groupByDay(entries, (entry) => entry.day);
        }
        function dayLabel(day) {
          if (!day) return "Dates multiples ou à vérifier";
          return formatDate(/* @__PURE__ */ new Date(`${day}T00:00:00Z`), { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
        }
        function formatDate(date, options) {
          return new Intl.DateTimeFormat("fr-FR", options).formatToParts(date).map(
            (part) => part.type === "weekday" || part.type === "month" ? part.value.replace(/^\p{L}/u, (letter) => letter.toLocaleUpperCase("fr-FR")) : part.value
          ).join("");
        }
        const api = { validDate, parsePeriods, periodDay, formatPeriods, boundsDay, groupByDay, groupEventsByPeriod, dayLabel, formatDate };
        if (typeof module !== "undefined" && module.exports) module.exports = api;
        else root.agendaPeriods = api;
      })(globalThis);
    }
  });

  // agenda-independant/read-json.js
  var require_read_json = __commonJS({
    "agenda-independant/read-json.js"(exports, module) {
      "use strict";
      async function readJson(response, limit) {
        if (!response.body) throw new Error("Réponse de la source sans contenu.");
        const reader = response.body.getReader();
        const chunks = [];
        let bytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > limit) {
              await reader.cancel();
              throw new Error("Réponse de la source trop volumineuse.");
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
        const buffer = new Uint8Array(bytes);
        let offset = 0;
        for (const chunk of chunks) {
          buffer.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return JSON.parse(new TextDecoder().decode(buffer));
      }
      async function fetchJson(url, fetchImpl, limit, source = "Source") {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new DOMException("Délai dépassé", "TimeoutError")), 12e3);
        try {
          const response = await fetchImpl(url, { signal: controller.signal, redirect: "error" });
          if (!response.ok) throw new Error(`${source} indisponible : HTTP ${response.status}`);
          return await readJson(response, limit);
        } finally {
          clearTimeout(timer);
        }
      }
      module.exports = { readJson, fetchJson };
    }
  });

  // agenda-independant/datatourisme.js
  var require_datatourisme = __commonJS({
    "agenda-independant/datatourisme.js"(exports, module) {
      "use strict";
      var { validDate } = require_periodes();
      var { fetchJson } = require_read_json();
      var endpoint = "https://tabular-api.data.gouv.fr/api/resources/2c6023f2-ffce-4c1a-9728-bdc020e463b5/data/";
      var fields = ["Nom_du_POI", "Code_postal_et_commune", "Periodes_regroupees", "Createur_de_la_donnee", "Date_de_mise_a_jour", "URI_ID_du_POI", "Categories_de_POI"];
      var brocanteCategories = /* @__PURE__ */ new Set([
        "https://www.datatourisme.fr/ontology/core#GarageSale",
        "https://www.datatourisme.fr/ontology/core#BricABrac"
      ]);
      var normalize = (value) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("fr");
      var earthRadius = 6371;
      var radians = (degrees) => degrees * Math.PI / 180;
      function validRadius(latitude, longitude, radius) {
        return Number.isFinite(latitude) && Math.abs(latitude) <= 90 && Number.isFinite(longitude) && Math.abs(longitude) <= 180 && Number.isFinite(radius) && radius > 0 && radius <= 50;
      }
      function distanceKm(latitude, longitude, otherLatitude, otherLongitude) {
        const lat1 = radians(latitude);
        const lat2 = radians(otherLatitude);
        const a = Math.sin((lat2 - lat1) / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(radians(otherLongitude - longitude) / 2) ** 2;
        return 2 * earthRadius * Math.asin(Math.sqrt(Math.min(1, a)));
      }
      async function searchDatatourisme(commune, { type = "tous", page = 1, postal = "", latitude, longitude, radius, national = false, fetchImpl = fetch } = {}) {
        const url = new URL(endpoint);
        const around = radius !== void 0;
        if (around) {
          if (!validRadius(latitude, longitude, radius)) throw new Error("Rayon ou coordonnées invalides.");
          const angular = radius / earthRadius;
          const latitudeDelta = angular * 180 / Math.PI;
          const margin = 1e-6;
          url.searchParams.set("Latitude__greater", String(Math.max(-90, latitude - latitudeDelta) - margin));
          url.searchParams.set("Latitude__less", String(Math.min(90, latitude + latitudeDelta) + margin));
          if (Math.abs(latitude) + latitudeDelta + margin < 90) {
            const longitudeDelta = Math.asin(Math.sin(angular) / Math.cos(radians(latitude))) * 180 / Math.PI + margin;
            if (longitude - longitudeDelta > -180 && longitude + longitudeDelta < 180) {
              url.searchParams.set("Longitude__greater", String(longitude - longitudeDelta));
              url.searchParams.set("Longitude__less", String(longitude + longitudeDelta));
            }
          }
        } else if (!national) {
          url.searchParams.set("Code_postal_et_commune__contains", postal || commune);
        }
        url.searchParams.set("columns", [...fields, "Adresse_postale", "Description", ...around ? ["Latitude", "Longitude"] : []].join(","));
        url.searchParams.set("page_size", "25");
        url.searchParams.set("page", String(page));
        if (type === "brocante") {
          url.searchParams.set("or", "(Categories_de_POI__contains.GarageSale,Categories_de_POI__contains.BricABrac)");
        }
        const data = await fetchJson(url, fetchImpl, 1024 * 1024);
        if (!Array.isArray(data.data) || !data.meta || !Number.isInteger(data.meta.total) || data.meta.total < 0 || data.data.length > 25) {
          throw new Error("Format de la source inattendu.");
        }
        const results = [];
        let ignored = 0;
        let nonMatching = 0;
        for (const record of data.data) {
          const values = fields.map((field) => record && record[field]);
          if (values.some((value) => typeof value !== "string" || !value.trim() || value.length > 2e3 || /[\u0000-\u001f\u007f]/u.test(value))) {
            ignored++;
            continue;
          }
          const [title, postalCity, periods, creator, updated, link, categories] = values;
          const brocante = categories.split("|").some((value) => brocanteCategories.has(value));
          const separator = postalCity.indexOf("#");
          const lat = record.Latitude;
          const lon = record.Longitude;
          const hasCoordinates = typeof lat === "number" && typeof lon === "number" && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
          const distance = around && hasCoordinates ? distanceKm(latitude, longitude, lat, lon) : null;
          const matchingPlace = national || (around ? distance !== null && distance <= radius : postal ? postalCity.slice(0, separator).trim() === postal && normalize(postalCity.slice(separator + 1).trim()) === normalize(commune) : normalize(postalCity).includes(normalize(commune)));
          if (!matchingPlace || type === "brocante" && !brocante) {
            nonMatching++;
            continue;
          }
          let source;
          try {
            source = new URL(link);
          } catch {
            ignored++;
            continue;
          }
          if (separator < 0 || !postalCity.slice(separator + 1).trim() || !validDate(updated) || source.protocol !== "https:" || source.hostname !== "data.datatourisme.fr" || source.username || source.password || source.port) {
            ignored++;
            continue;
          }
          results.push({
            titre: title.trim(),
            commune: postalCity.slice(separator + 1).trim(),
            codePostal: postalCity.slice(0, separator).trim(),
            periodes: periods.trim(),
            lieu: typeof record.Adresse_postale === "string" && record.Adresse_postale.length <= 500 ? record.Adresse_postale.trim() : "",
            description: typeof record.Description === "string" && record.Description.length <= 5e3 ? record.Description.trim() : "",
            ...around ? { distanceKm: Number(distance.toFixed(1)) } : {},
            brocante,
            auteur: creator.trim(),
            miseAJour: updated,
            source: source.href
          });
        }
        return { results, total: data.meta.total, ignored, nonMatching, page };
      }
      module.exports = { searchDatatourisme, validRadius };
    }
  });

  // agenda-independant/collectivites.js
  var require_collectivites = __commonJS({
    "agenda-independant/collectivites.js"(exports, module) {
      "use strict";
      var { fetchJson } = require_read_json();
      var sources = {
        nantes: {
          name: "Nantes Métropole",
          base: "https://data.nantesmetropole.fr",
          dataset: "244400404_agenda-evenements-nantes-metropole_v3",
          city: "ville",
          tags: "types_libelles",
          title: "nom",
          end: "date",
          fields: "nom,ville,date,modification,lieu,adresse,lien_agenda"
        },
        paris: {
          name: "Ville de Paris",
          base: "https://opendata.paris.fr",
          dataset: "que-faire-a-paris-",
          city: "address_city",
          tags: "qfap_tags",
          title: "title",
          end: "date_end",
          fields: "title,address_city,date_start,date_end,updated_at,address_name,address_street,url"
        },
        bordeaux: {
          name: "Bordeaux Métropole",
          base: "https://datahub.bordeaux-metropole.fr",
          dataset: "met_agenda",
          city: "location_city",
          tags: "keywords_fr",
          title: "title_fr",
          end: "lastdate_end",
          fields: "uid,title_fr,location_city,firstdate_begin,lastdate_end,updatedat,location_name,location_address,originagenda_title"
        },
        orleans: {
          name: "Orléans Métropole",
          base: "https://data.orleans-metropole.fr",
          dataset: "agenda-orleans-metropole",
          city: "location_city",
          tags: "keywords_fr",
          title: "title_fr",
          end: "lastdate_end",
          fields: "uid,title_fr,location_city,firstdate_begin,lastdate_end,updatedat,location_name,location_address,originagenda_title,canonicalurl"
        },
        clermont: {
          name: "Clermont Auvergne Métropole",
          base: "https://opendata.clermontmetropole.eu",
          dataset: "agenda-vcf",
          city: "localisation_adresse_commune_nom",
          tags: "informationsfeteetmanifestation_categories_item_libellefr",
          title: "nom",
          end: "ouverture_datefin",
          fields: "id,nom,gestion_datemodification,gestion_membreproprietaire_nom,localisation_adresse_commune_nom,localisation_adresse_nomdulieu,localisation_adresse_adresse1,ouverture_datedebut,ouverture_datefin"
        },
        occitanie: {
          name: "Région Occitanie",
          base: "https://data.laregion.fr",
          dataset: "agendas-participatif-des-sorties-en-occitanie",
          city: "commune",
          tags: "thematique",
          title: "titre",
          end: "date_fin",
          fields: "titre,commune,date_debut,date_fin,adresse,url"
        },
        frontonnais: {
          name: "Communauté de communes du Frontonnais",
          base: "https://data.haute-garonne.fr",
          dataset: "agenda-du-frontonnais",
          city: "location_city",
          tags: "keywords_fr",
          title: "title_fr",
          end: "lastdate_end",
          fields: "uid,title_fr,location_city,firstdate_begin,lastdate_end,updatedat,location_name,location_address,originagenda_title,canonicalurl"
        },
        auterivain: {
          name: "Communauté de communes du Bassin Auterivain",
          base: "https://data.haute-garonne.fr",
          dataset: "agenda-du-bassin-auterivain",
          city: "location_city",
          tags: "keywords_fr",
          title: "title_fr",
          end: "lastdate_end",
          fields: "uid,title_fr,location_city,firstdate_begin,lastdate_end,updatedat,location_name,location_address,originagenda_title,canonicalurl"
        },
        hautegaronne: {
          name: "Département de la Haute-Garonne",
          base: "https://data.haute-garonne.fr",
          dataset: "evenements-publics",
          city: "location_city",
          tags: "keywords_fr",
          title: "title_fr",
          end: "lastdate_end",
          fields: "uid,title_fr,location_city,firstdate_begin,lastdate_end,updatedat,location_name,location_address,originagenda_title,canonicalurl"
        },
        paysdelaloire: {
          name: "Région des Pays de la Loire",
          base: "https://data.paysdelaloire.fr",
          dataset: "agenda-culture-de-la-region-des-pays-de-la-loire",
          city: "location_city",
          tags: "keywords_fr",
          title: "title_fr",
          end: "lastdate_end",
          fields: "uid,title_fr,location_city,firstdate_begin,lastdate_end,updatedat,location_name,location_address,origin_title,canonicalurl"
        }
      };
      var text = (value) => typeof value === "string" && value.trim().length <= 500 && !/[\u0000-\u001f\u007f]/u.test(value) ? value.trim() : "";
      function safeLink(value, hosts, fallback) {
        try {
          const url = new URL(value);
          if (url.protocol === "https:" && hosts.includes(url.hostname) && !url.username && !url.password && !url.port) return url.href;
        } catch {
        }
        return fallback;
      }
      async function searchCollectivite(source, commune, { type = "tous", page = 1, upcoming = false, fetchImpl = fetch } = {}) {
        const config = sources[source];
        if (!config) throw new Error("Source inconnue.");
        const datasetApi = new URL(`/api/explore/v2.1/catalog/datasets/${config.dataset}`, config.base);
        const url = new URL(`${datasetApi.href}/records`);
        let where = `search(${config.city}, ${JSON.stringify(commune)})`;
        if (type === "brocante") {
          where += ` AND (search(${config.tags}, "brocante") OR search(${config.tags}, "vide-grenier") OR search(${config.title}, "brocante") OR search(${config.title}, "vide-grenier"))`;
        }
        if (upcoming) {
          const now = /* @__PURE__ */ new Date();
          const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
          where += ` AND ${config.end} >= date'${today}'`;
          url.searchParams.set("order_by", `${config.end} ASC`);
        }
        url.searchParams.set("where", where);
        url.searchParams.set("select", config.fields);
        url.searchParams.set("limit", "25");
        url.searchParams.set("offset", String((page - 1) * 25));
        const [data, metadata] = await Promise.all([
          fetchJson(url, fetchImpl, 1024 * 1024),
          source === "occitanie" ? fetchJson(datasetApi, fetchImpl, 1024 * 1024) : null
        ]);
        const datasetUpdated = source === "occitanie" ? text(metadata?.metas?.default?.data_processed) : "";
        if (source === "occitanie" && (!datasetUpdated || Number.isNaN(Date.parse(datasetUpdated)))) {
          throw new Error("Date de mise à jour du jeu absente.");
        }
        if (!Number.isInteger(data.total_count) || data.total_count < 0 || !Array.isArray(data.results) || data.results.length > 25) {
          throw new Error("Format de la source inattendu.");
        }
        const datasetUrl = `${config.base}/explore/dataset/${config.dataset}/`;
        const results = [];
        let ignored = 0;
        for (const record of data.results) {
          if (!record || typeof record !== "object") {
            ignored++;
            continue;
          }
          let titre, ville, lieu, debut, fin, updated, link, auteur;
          if (source === "nantes") {
            titre = text(record.nom);
            ville = text(record.ville);
            lieu = [text(record.lieu), text(record.adresse)].filter(Boolean).join(" — ");
            debut = text(record.date);
            fin = debut;
            updated = text(record.modification);
            link = safeLink(record.lien_agenda, ["openagenda.com"], datasetUrl);
            auteur = "Nantes Métropole";
          } else if (source === "paris") {
            titre = text(record.title);
            ville = text(record.address_city);
            lieu = [text(record.address_name), text(record.address_street)].filter(Boolean).join(" — ");
            debut = text(record.date_start);
            fin = text(record.date_end);
            updated = text(record.updated_at);
            link = safeLink(record.url, ["www.paris.fr", "paris.fr"], datasetUrl);
            auteur = "Ville de Paris";
          } else if (source === "occitanie") {
            titre = text(record.titre);
            ville = text(record.commune);
            lieu = text(record.adresse);
            debut = text(record.date_debut);
            fin = text(record.date_fin);
            updated = datasetUpdated;
            link = safeLink(record.url, ["www.laregion.fr", "laregion.fr"], datasetUrl);
            auteur = "Région Occitanie";
          } else if (source === "clermont") {
            titre = text(record.nom);
            ville = text(record.localisation_adresse_commune_nom);
            lieu = [text(record.localisation_adresse_nomdulieu), text(record.localisation_adresse_adresse1)].filter(Boolean).join(" — ");
            debut = text(record.ouverture_datedebut);
            fin = text(record.ouverture_datefin);
            updated = text(record.gestion_datemodification);
            auteur = text(record.gestion_membreproprietaire_nom);
            const datasetLink = new URL(datasetUrl);
            if (typeof record.id === "string" && /^\d{1,20}$/u.test(record.id)) datasetLink.searchParams.set("refine.id", record.id);
            link = datasetLink.href;
          } else {
            titre = text(record.title_fr);
            ville = text(record.location_city);
            lieu = [text(record.location_name), text(record.location_address)].filter(Boolean).join(" — ");
            debut = text(record.firstdate_begin);
            fin = text(record.lastdate_end);
            updated = text(record.updatedat);
            const datasetLink = new URL(datasetUrl);
            if (typeof record.uid === "string" && /^\d{1,20}$/u.test(record.uid)) datasetLink.searchParams.set("refine.uid", record.uid);
            link = source === "orleans" || source === "frontonnais" || source === "auterivain" || source === "hautegaronne" || source === "paysdelaloire" ? safeLink(record.canonicalurl, ["openagenda.com"], datasetLink.href) : datasetLink.href;
            auteur = text(source === "paysdelaloire" ? record.origin_title : record.originagenda_title);
          }
          if (!titre || !ville || !debut || !fin || !updated || !auteur) {
            ignored++;
            continue;
          }
          results.push({ titre, commune: ville, lieu, debut, fin, miseAJour: updated, miseAJourDuJeu: source === "occitanie", auteur, lien: link });
        }
        return { results, total: data.total_count, ignored, page };
      }
      module.exports = { searchCollectivite, sources };
    }
  });

  // agenda-independant/communes.js
  var require_communes = __commonJS({
    "agenda-independant/communes.js"(exports, module) {
      "use strict";
      var { fetchJson } = require_read_json();
      async function findCommunes(query, fetchImpl = fetch, departement = "") {
        const url = new URL("https://geo.api.gouv.fr/communes");
        const isPostal = /^\d{5}$/u.test(query);
        url.searchParams.set(isPostal ? "codePostal" : "nom", query);
        if (departement) url.searchParams.set("codeDepartement", departement);
        if (!isPostal) url.searchParams.set("boost", "population");
        url.searchParams.set("fields", "nom,code,codesPostaux,departement,centre");
        url.searchParams.set("limit", "10");
        const data = await fetchJson(url, fetchImpl, 128 * 1024, "Répertoire");
        if (!Array.isArray(data) || data.length > 10) throw new Error("Format du répertoire inattendu.");
        const communes = data.filter((item) => item && typeof item.nom === "string" && item.nom.trim() && item.nom.length <= 80 && !/[\u0000-\u001f\u007f#]/u.test(item.nom) && typeof item.code === "string" && /^[0-9A-Z]{5}$/u.test(item.code) && item.departement && typeof item.departement.nom === "string" && (!departement || item.departement.code === departement) && item.departement.nom.length <= 100 && !/[\u0000-\u001f\u007f]/u.test(item.departement.nom) && Array.isArray(item.codesPostaux) && item.codesPostaux.length > 0 && item.codesPostaux.length <= 50 && item.codesPostaux.every((code) => typeof code === "string" && /^\d{5}$/u.test(code))).map((item) => ({
          nom: item.nom.trim(),
          code: item.code,
          departement: item.departement.nom,
          ...typeof item.departement.code === "string" && /^(?:0[1-9]|[1-9][0-9]|2[AB]|97[0-9])$/u.test(item.departement.code) ? { codeDepartement: item.departement.code } : {},
          ...item.centre && item.centre.type === "Point" && Array.isArray(item.centre.coordinates) && item.centre.coordinates.length === 2 && item.centre.coordinates.every(Number.isFinite) && Math.abs(item.centre.coordinates[0]) <= 180 && Math.abs(item.centre.coordinates[1]) <= 90 ? { longitude: item.centre.coordinates[0], latitude: item.centre.coordinates[1] } : {},
          codesPostaux: item.codesPostaux
        }));
        return { communes, ignored: data.length - communes.length };
      }
      module.exports = { findCommunes };
    }
  });

  // agenda-independant/adsense.js
  var require_adsense = __commonJS({
    "agenda-independant/adsense.js"(exports, module) {
      "use strict";
      var ADSENSE_CLIENT = "ca-pub-0597328941133117";
      var ADSENSE_ORIGIN = "https://generation-liaison.fr";
      var ADSENSE_SLOTS = Object.freeze({
        afterSearch: "8678334580",
        betweenAgendas: "6377448180",
        afterAgendas: "7814332131",
        results: "9957600547"
      });
      function createAdsenseManager({ window: window2, document: document2, location: location2 }) {
        let state = "idle";
        const pendingAds = [];
        function restorePlaceholder(ad) {
          ad.element.remove();
          ad.placeholder.hidden = false;
        }
        function requestAd(ad) {
          try {
            (window2.adsbygoogle = window2.adsbygoogle || []).push({});
          } catch (error) {
            console.error("Impossible d’initialiser un emplacement AdSense.", error);
            restorePlaceholder(ad);
          }
        }
        function loadScript() {
          const script = document2.createElement("script");
          script.async = true;
          script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`;
          script.crossOrigin = "anonymous";
          script.onload = () => {
            state = "loaded";
            for (const ad of pendingAds.splice(0)) {
              if (ad.element.isConnected) requestAd(ad);
            }
          };
          script.onerror = (error) => {
            state = "failed";
            console.error("Impossible de charger le script Google AdSense.", error);
            for (const ad of pendingAds.splice(0)) {
              if (ad.element.isConnected) restorePlaceholder(ad);
            }
          };
          state = "loading";
          document2.head.append(script);
        }
        function mount(container, slotId) {
          if (location2.origin !== ADSENSE_ORIGIN || !container || state === "failed") return false;
          const placeholder = container.querySelector(".ad-slot-placeholder");
          if (!placeholder) return false;
          const element = document2.createElement("ins");
          element.className = "adsbygoogle";
          element.style.display = "block";
          element.setAttribute("data-ad-client", ADSENSE_CLIENT);
          element.setAttribute("data-ad-slot", slotId);
          element.setAttribute("data-ad-format", "auto");
          element.setAttribute("data-full-width-responsive", "true");
          placeholder.hidden = true;
          container.append(element);
          const ad = { element, placeholder };
          if (state === "loaded") {
            if (element.isConnected) requestAd(ad);
            return true;
          }
          for (let index = pendingAds.length - 1; index >= 0; index--) {
            if (!pendingAds[index].element.isConnected) pendingAds.splice(index, 1);
          }
          pendingAds.push(ad);
          if (state === "idle") loadScript();
          return true;
        }
        return { mount };
      }
      module.exports = { ADSENSE_SLOTS, createAdsenseManager };
    }
  });

  // agenda-independant/public.js
  var require_public = __commonJS({
    "agenda-independant/public.js"() {
      var { searchDatatourisme } = require_datatourisme();
      var { searchCollectivite } = require_collectivites();
      var { findCommunes } = require_communes();
      var { validDate, parsePeriods, formatPeriods, boundsDay, groupByDay, groupEventsByPeriod, dayLabel, formatDate } = require_periodes();
      var { ADSENSE_SLOTS, createAdsenseManager } = require_adsense();
      var byId = (id) => document.getElementById(id);
      var adsense = createAdsenseManager({ window, document, location });
      var fetchPublic = (url, options) => fetch(url, { ...options, credentials: "omit", referrerPolicy: "no-referrer" });
      function combinedSignal(signals) {
        if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
        const combined = new AbortController();
        for (const signal of signals) {
          if (signal.aborted) {
            combined.abort(signal.reason);
            break;
          }
          signal.addEventListener("abort", () => combined.abort(signal.reason), { once: true, signal: combined.signal });
        }
        return combined.signal;
      }
      var searchFetch = (controller) => (url, options) => fetchPublic(url, {
        ...options,
        signal: combinedSignal([options.signal, controller.signal])
      });
      var normalize = (value) => value.normalize("NFD").replace(/[\u0300-\u036f]/gu, "").toLocaleLowerCase("fr").replace(/[-\u2010-\u2015'\u2019]/gu, " ").replace(/\s+/gu, " ").trim();
      var localDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      function weekendDates(date) {
        const saturday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
        saturday.setDate(saturday.getDate() + (saturday.getDay() === 0 ? -1 : 6 - saturday.getDay()));
        const sunday = new Date(saturday.getFullYear(), saturday.getMonth(), saturday.getDate() + 1);
        return [localDate(saturday), localDate(sunday)];
      }
      var validPlace = (value) => value.length >= 2 && value.length <= 80 && /^[\p{L}\p{M}\p{N} '\u2019-]+$/u.test(value);
      var departments = byId("commune-department");
      var selectedCommune = null;
      var nationalData = null;
      var nationalQuery = null;
      var nationalLoading = false;
      var nationalPreview = false;
      var nationalRevision = 0;
      var nationalController = null;
      var communeRevision = 0;
      var communeLoading = false;
      var communeController = null;
      var collectivityQuery = null;
      var collectivityLoading = false;
      var collectivityRevision = 0;
      var collectivityController = null;
      function line(parent, value) {
        const element = document.createElement("p");
        element.textContent = value;
        parent.append(element);
        return element;
      }
      function dateHeading(parent, day) {
        const heading = document.createElement("h2");
        heading.className = "date-heading";
        if (day) {
          const date = /* @__PURE__ */ new Date(`${day}T00:00:00Z`);
          const badge = document.createElement("span");
          badge.className = "date-badge";
          badge.setAttribute("aria-hidden", "true");
          const month = document.createElement("span");
          month.textContent = formatDate(date, { month: "short", timeZone: "UTC" });
          const number = document.createElement("strong");
          number.textContent = String(date.getUTCDate());
          badge.append(month, number);
          heading.append(badge);
        }
        const label = document.createElement("span");
        label.className = "date-label";
        const today = /* @__PURE__ */ new Date();
        const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
        const relative = day === localDate(today) ? "Aujourd’hui · " : day === localDate(tomorrow) ? "Demain · " : "";
        label.textContent = relative + dayLabel(day);
        heading.append(label);
        if (day && [0, 6].includes((/* @__PURE__ */ new Date(`${day}T00:00:00Z`)).getUTCDay())) {
          const weekend = document.createElement("span");
          weekend.className = "date-weekend";
          weekend.textContent = "Week-end";
          heading.append(weekend);
        }
        parent.append(heading);
      }
      function dateGroup(parent, day) {
        const group = document.createElement("div");
        group.className = "date-group";
        dateHeading(group, day);
        const items = document.createElement("div");
        items.className = "date-group-items";
        group.append(items);
        parent.append(group);
        return items;
      }
      function resultCard(place, titleText) {
        const card = document.createElement("article");
        card.className = "event";
        const details = document.createElement("details");
        details.className = "event-details";
        const summary = document.createElement("summary");
        const title = document.createElement("h3");
        title.textContent = titleText;
        line(summary, place).className = "event-place";
        const action = document.createElement("span");
        action.className = "event-action";
        const show = document.createElement("span");
        show.className = "event-action-show";
        show.textContent = "Voir les détails";
        const hide = document.createElement("span");
        hide.className = "event-action-hide";
        hide.textContent = "Masquer les détails";
        action.append(show, hide);
        summary.append(title, action);
        details.append(summary);
        card.append(details);
        return { card, details };
      }
      function addToPersonalAgenda(card, title, city, day) {
        const allowed = ["https://generation-liaison.fr", "https://generation-liaison.onrender.com"];
        const incoming = new URLSearchParams(location.search).get("application");
        const appOrigin = allowed.includes(location.origin) ? location.origin : allowed.includes(incoming) ? incoming : "https://generation-liaison.fr";
        const destination = new URL("/app-mobile.html", appOrigin);
        destination.hash = new URLSearchParams({ sortie: "1", titre: title, commune: city, jour: day }).toString();
        const anchor = document.createElement("a");
        anchor.className = "event-save";
        anchor.href = destination.href;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        anchor.textContent = "Ajouter à mon agenda";
        anchor.setAttribute("aria-label", `Ajouter ${title} à mon agenda (nouvelle fenêtre)`);
        card.append(anchor);
      }
      function showSearchStatus(element) {
        const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
        element.scrollIntoView({ behavior, block: "start" });
      }
      function appendResult(parent, card, position) {
        parent.append(card);
        if (position % 10 !== 0) return;
        const ad = document.createElement("aside");
        ad.className = "ad-slot result-ad";
        ad.setAttribute("aria-label", "Publicité");
        const title = document.createElement("strong");
        title.textContent = "Publicité · en préparation";
        const notice = document.createElement("p");
        notice.textContent = "Emplacement réservé : aucune publicité ni suivi publicitaire n’est activé.";
        const placeholder = document.createElement("div");
        placeholder.className = "ad-slot-placeholder";
        placeholder.append(title, notice);
        ad.append(placeholder);
        parent.append(ad);
        adsense.mount(ad, ADSENSE_SLOTS.results);
      }
      function link(parent, url, label) {
        const element = document.createElement("a");
        element.href = url;
        element.target = "_blank";
        element.rel = "noopener noreferrer";
        element.textContent = label;
        element.setAttribute("aria-label", `${label} — consulter la source (nouvelle fenêtre)`);
        parent.append(element);
      }
      function setPages(prefix, data) {
        byId(`${prefix}-pages`).hidden = data.total <= 25;
        byId(`${prefix}-previous`).disabled = data.page <= 1;
        byId(`${prefix}-next`).disabled = data.page >= 100 || data.page * 25 >= data.total;
      }
      function renderNational() {
        if (!nationalData || !nationalQuery) return;
        const results = byId("national-results");
        results.replaceChildren();
        const startInput = byId("date-start");
        const endInput = byId("date-end");
        const start = startInput.value;
        const end = endInput.value;
        if (!startInput.validity.valid || !endInput.validity.valid || start && !validDate(start) || end && !validDate(end) || start && end && start > end) {
          byId("national-pages").hidden = true;
          byId("national-status").textContent = "Vérifiez les dates : le début doit précéder ou égaler la fin.";
          return;
        }
        const today = localDate(/* @__PURE__ */ new Date());
        if (end && end < today) {
          byId("national-pages").hidden = true;
          byId("national-status").textContent = "La date de fin est passée. Choisissez une date à partir d’aujourd’hui.";
          return;
        }
        const earliest = !start || today > start ? today : start;
        let unknown = 0;
        const visible = nationalData.results.filter((item) => {
          const periods = parsePeriods(item.periodes);
          const matches = (!earliest || !end || earliest <= end) && periods.ranges.some(([from, to]) => (!earliest || to >= earliest) && (!end || from <= end));
          if (!matches && periods.unknown) unknown++;
          return matches;
        });
        if (nationalQuery.national) {
          byId("national-status").textContent = "";
          if (nationalData.ignored) byId("national-status").textContent += ` ${nationalData.ignored} résultat(s) incomplet(s) non affiché(s).`;
        } else if (nationalQuery.radius) {
          byId("national-status").textContent = (unknown ? `${unknown} résultat(s) aux dates non interprétables masqué(s). ` : "") + (nationalData.ignored ? `${nationalData.ignored} résultat(s) incomplet(s) non affiché(s). ` : "") + (nationalData.nonMatching ? `${nationalData.nonMatching} résultat(s) sans correspondance non affiché(s). ` : "") + (nationalData.total > 2500 ? "Les 2 500 premières correspondances sont accessibles." : "");
        } else {
          byId("national-status").textContent = `Page ${nationalData.page} · ${visible.length} résultat(s) affiché(s) sur ${nationalData.total} correspondance(s) selon DATAtourisme.` + (nationalQuery.postal ? ` Le total concerne le code postal ${nationalQuery.postal} ; seul « ${nationalQuery.commune} » est retenu sur cette page.` : "");
          byId("national-status").textContent += " Le filtre de dates ne concerne que cette page. Une annonce peut apparaître à plusieurs dates ; les périodes sans jour précis restent séparées." + (unknown ? ` ${unknown} résultat(s) aux dates non interprétables masqué(s).` : "") + (nationalData.ignored ? ` ${nationalData.ignored} résultat(s) incomplet(s) non affiché(s).` : "") + (nationalData.nonMatching ? ` ${nationalData.nonMatching} résultat(s) sans correspondance non affiché(s).` : "") + (nationalData.total > 2500 ? " Les 2 500 premières correspondances sont accessibles." : "");
        }
        if (!visible.length) {
          const suggestions = [];
          if (start || end) suggestions.push("modifiez ou effacez les dates");
          if (nationalData.total > 25 && (nationalData.page > 1 || nationalData.page < 100 && nationalData.page * 25 < nationalData.total)) {
            suggestions.push("consultez les autres pages");
          }
          suggestions.push(nationalQuery.national ? "recherchez une commune ou un code postal" : "essayez une autre commune, un autre type ou une autre distance");
          byId("national-status").textContent += ` Aucun événement affiché sur cette page : ${suggestions.join(" ; ")}.`;
        }
        let position = 0;
        for (const [day, entries] of groupEventsByPeriod(visible, earliest, end, true)) {
          if (nationalQuery.radius) entries.sort((a, b) => a.item.distanceKm - b.item.distanceKm);
          const items = dateGroup(results, day);
          for (const { item } of entries) {
            const { card, details } = resultCard([item.codePostal, item.commune].filter(Boolean).join(" "), item.titre);
            if (nationalQuery.radius && Number.isFinite(item.distanceKm)) {
              line(details, `À environ ${item.distanceKm.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} km de ${nationalQuery.commune} (à vol d’oiseau).`);
            }
            line(details, item.lieu ? `Lieu indiqué : ${item.lieu}` : "Lieu précis à confirmer auprès de la source.");
            const currentPeriods = parsePeriods(item.periodes).ranges.filter(([, to]) => to >= today).map(([from, to]) => `${from}<->${to}`).join("|");
            line(details, `Périodes indiquées : ${formatPeriods(currentPeriods)}`);
            if (item.description) line(details, item.description);
            line(details, `${item.auteur} via DATAtourisme · Mise à jour : ${item.miseAJour} · Licence Ouverte 2.0`).className = "event-attribution";
            addToPersonalAgenda(card, item.titre, item.commune, day);
            appendResult(items, card, ++position);
          }
        }
        setPages("national", nationalData);
      }
      async function searchNational(query) {
        if (nationalLoading) return;
        const revision = nationalRevision;
        const controller = new AbortController();
        nationalController = controller;
        nationalLoading = true;
        nationalPreview = Boolean(query.national);
        byId("national-submit").disabled = !nationalPreview;
        byId("national-pages").hidden = true;
        byId("national-results").replaceChildren();
        byId("national-status").textContent = "Recherche sur DATAtourisme…";
        nationalData = null;
        nationalQuery = null;
        try {
          const data = await searchDatatourisme(query.commune, { ...query, fetchImpl: searchFetch(controller) });
          if (revision !== nationalRevision) return;
          nationalData = data;
          nationalQuery = query;
          renderNational();
          if (!query.national && (selectedCommune || !communeLoading && !byId("commune-results").children.length)) showSearchStatus(byId("national-status"));
        } catch (error) {
          if (revision === nationalRevision) {
            console.error("Recherche DATATourisme impossible.", error);
            byId("national-status").textContent = "La source est indisponible ou inaccessible depuis ce navigateur. Réessayez plus tard.";
            if (!query.national && (selectedCommune || !communeLoading && !byId("commune-results").children.length)) showSearchStatus(byId("national-status"));
          }
        } finally {
          if (revision === nationalRevision) {
            nationalController = null;
            nationalLoading = false;
            nationalPreview = false;
            byId("national-submit").disabled = false;
          }
        }
      }
      function invalidateNational() {
        if (!nationalLoading && !nationalQuery) return;
        nationalRevision++;
        if (nationalController) nationalController.abort();
        nationalController = null;
        nationalLoading = false;
        nationalPreview = false;
        byId("national-submit").disabled = false;
        nationalData = null;
        nationalQuery = null;
        byId("national-results").replaceChildren();
        byId("national-pages").hidden = true;
        byId("national-status").textContent = "Les critères ont changé. Lancez une nouvelle recherche.";
      }
      byId("national-city").addEventListener("input", () => {
        invalidateNational();
        selectedCommune = null;
        byId("commune-selected").textContent = "";
        byId("commune-agenda-links").hidden = true;
      });
      byId("national-type").addEventListener("change", invalidateNational);
      byId("national-radius").addEventListener("change", invalidateNational);
      function searchSelectedNational() {
        const commune = byId("national-city").value.trim();
        const radius = Number(byId("national-radius").value);
        if (radius && (!selectedCommune || selectedCommune.nom !== commune || !Number.isFinite(selectedCommune.latitude) || !Number.isFinite(selectedCommune.longitude))) {
          byId("national-status").textContent = "Pour utiliser un rayon, choisissez une commune disposant de coordonnées.";
          byId("national-city").focus();
          return;
        }
        searchNational({
          commune,
          type: byId("national-type").value,
          page: 1,
          ...radius ? { latitude: selectedCommune.latitude, longitude: selectedCommune.longitude, radius } : { postal: selectedCommune && selectedCommune.nom === commune ? selectedCommune.postal : "" }
        });
      }
      byId("national-form").addEventListener("submit", (event) => {
        event.preventDefault();
        if (nationalPreview) invalidateNational();
        const commune = byId("national-city").value.trim();
        if (!validPlace(commune)) {
          byId("national-status").textContent = "Indiquez un nom de commune ou un code postal valide.";
          return;
        }
        if (selectedCommune && selectedCommune.nom === commune) {
          searchSelectedNational();
          return;
        }
        const needsChoice = Boolean(Number(byId("national-radius").value) || departments.value);
        findNationalCommunes(needsChoice);
        if (!needsChoice) {
          searchSelectedNational();
        } else {
          invalidateNational();
          byId("national-status").textContent = "Choisissez une commune dans les propositions pour afficher ses événements.";
        }
      });
      for (const id of ["date-start", "date-end"]) byId(id).addEventListener("input", renderNational);
      byId("national-today").addEventListener("click", () => {
        byId("date-start").value = byId("date-end").value = localDate(/* @__PURE__ */ new Date());
        renderNational();
      });
      byId("national-weekend").addEventListener("click", () => {
        [byId("date-start").value, byId("date-end").value] = weekendDates(/* @__PURE__ */ new Date());
        renderNational();
      });
      byId("national-dates-clear").addEventListener("click", () => {
        byId("date-start").value = "";
        byId("date-end").value = "";
        renderNational();
      });
      byId("national-previous").addEventListener("click", () => searchNational({ ...nationalQuery, page: nationalQuery.page - 1 }));
      byId("national-next").addEventListener("click", () => searchNational({ ...nationalQuery, page: nationalQuery.page + 1 }));
      searchNational({ commune: "", type: "tous", page: 1, national: true });
      function invalidateCommunes() {
        const status = byId("commune-status");
        const changedMessage = "Les critères ont changé. Lancez une nouvelle recherche.";
        const showChanged = communeLoading || status.textContent === changedMessage;
        communeRevision++;
        if (communeController) communeController.abort();
        communeController = null;
        communeLoading = false;
        byId("commune-results").replaceChildren();
        status.textContent = showChanged ? changedMessage : "";
      }
      byId("national-city").addEventListener("input", invalidateCommunes);
      departments.addEventListener("change", () => {
        selectedCommune = null;
        byId("commune-selected").textContent = "";
        byId("commune-agenda-links").hidden = true;
        invalidateNational();
        invalidateCommunes();
      });
      async function findNationalCommunes(needsChoice) {
        if (communeLoading) return;
        const query = byId("national-city").value.trim();
        if (!validPlace(query)) {
          byId("commune-status").textContent = "Indiquez un nom de commune ou un code postal valide.";
          return;
        }
        const revision = communeRevision;
        const radius = byId("national-radius").value;
        const type = byId("national-type").value;
        const reportChoiceProblem = (message) => {
          if (revision === communeRevision && needsChoice && !selectedCommune && radius === byId("national-radius").value && type === byId("national-type").value) {
            byId("national-status").textContent = message;
          }
        };
        const controller = new AbortController();
        communeController = controller;
        communeLoading = true;
        byId("commune-results").replaceChildren();
        byId("commune-status").textContent = "Recherche des communes…";
        try {
          const data = await findCommunes(query, searchFetch(controller), departments.value);
          if (revision !== communeRevision) return;
          byId("commune-status").textContent = data.communes.length ? data.ignored ? `${data.ignored} résultat(s) incomplet(s) non affiché(s).` : "" : `Aucune commune proposée. Vérifiez le nom ou le code postal.${data.ignored ? ` ${data.ignored} résultat(s) incomplet(s) non affiché(s).` : ""}`;
          if (!data.communes.length) reportChoiceProblem("Aucune commune utilisable. Vérifiez le nom ou le code postal.");
          const only = data.communes.length === 1 && !data.ignored ? data.communes[0] : null;
          const postals = only ? [...new Set(only.codesPostaux)] : [];
          const exactPostal = /^\d{5}$/u.test(query) && postals.includes(query) ? query : only && normalize(query) === normalize(only.nom) && postals.length === 1 ? postals[0] : "";
          let automaticChoice = null;
          for (const commune of data.communes) {
            for (const postal of new Set(commune.codesPostaux)) {
              const button = document.createElement("button");
              button.type = "button";
              button.className = "secondary";
              button.textContent = `${commune.nom} (${postal}, ${commune.departement})`;
              button.addEventListener("click", () => {
                invalidateNational();
                const department = [...departments.options].find((option) => option.value && (commune.codeDepartement ? option.value === commune.codeDepartement : normalize(option.textContent.replace(/^[^—]+—\s*/u, "")) === normalize(commune.departement)));
                selectedCommune = {
                  nom: commune.nom,
                  postal,
                  departement: department ? department.value : "",
                  latitude: commune.latitude,
                  longitude: commune.longitude
                };
                byId("national-city").value = commune.nom;
                byId("commune-selected").textContent = `${commune.nom} (${postal}, ${commune.departement}) sélectionné.` + (department ? "" : " Département non reconnu : recherchez les liens par nom de territoire.");
                byId("commune-agenda-links").hidden = !department;
                searchSelectedNational();
              });
              byId("commune-results").append(button);
              if (commune === only && postal === exactPostal) automaticChoice = button;
            }
          }
          if (needsChoice && radius === byId("national-radius").value && type === byId("national-type").value) {
            if (automaticChoice && (!Number(radius) || Number.isFinite(only.latitude) && Number.isFinite(only.longitude))) {
              automaticChoice.click();
            } else {
              if (automaticChoice && Number(radius)) {
                reportChoiceProblem("Coordonnées indisponibles pour cette commune. Choisissez une autre commune ou « Commune uniquement ».");
              }
              if (document.activeElement === byId("national-submit")) byId("commune-results").querySelector("button")?.focus();
            }
          }
        } catch (error) {
          if (revision === communeRevision) {
            console.error("Recherche de commune impossible.", error);
            byId("commune-status").textContent = "Le répertoire des communes est indisponible. Sans département ni rayon, une recherche directe des événements reste possible.";
            reportChoiceProblem("Répertoire des communes indisponible. Réessayez ou recherchez sans rayon ni département.");
          }
        } finally {
          if (revision === communeRevision) {
            communeController = null;
            communeLoading = false;
          }
        }
      }
      var licenses = {
        nantes: "Licence Ouverte 2.0",
        paris: "ODbL",
        bordeaux: "Licence Ouverte",
        orleans: "Licence Ouverte 2.0",
        clermont: "Licence Ouverte 2.0",
        occitanie: "Licence Ouverte 2.0",
        frontonnais: "Licence Ouverte 2.0",
        auterivain: "Licence Ouverte 2.0",
        hautegaronne: "Licence Ouverte 2.0",
        paysdelaloire: "Licence Ouverte 2.0"
      };
      async function searchLocal(query) {
        if (collectivityLoading) return;
        const revision = collectivityRevision;
        const controller = new AbortController();
        collectivityController = controller;
        collectivityLoading = true;
        byId("collectivite-form").querySelector("button").disabled = true;
        byId("collectivite-pages").hidden = true;
        byId("collectivite-results").replaceChildren();
        byId("collectivite-status").textContent = "Recherche auprès de la collectivité…";
        collectivityQuery = null;
        try {
          const data = await searchCollectivite(query.source, query.commune, { ...query, upcoming: true, fetchImpl: searchFetch(controller) });
          if (revision !== collectivityRevision) return;
          collectivityQuery = query;
          const today = localDate(/* @__PURE__ */ new Date());
          const visible = data.results.filter((item) => validDate(item.fin.slice(0, 10)) && item.fin.slice(0, 10) >= today);
          const hidden = data.results.length - visible.length;
          byId("collectivite-status").textContent = `Page ${data.page} · ${visible.length} résultat(s) affiché(s) sur ${data.total} correspondance(s).` + (hidden ? ` ${hidden} résultat(s) passé(s) ou aux dates non interprétables masqué(s).` : "") + (data.ignored ? ` ${data.ignored} résultat(s) incomplet(s) non affiché(s).` : "") + (data.total > 2500 ? " Les 2 500 premières correspondances sont accessibles." : "");
          let position = 0;
          for (const [day, items] of groupByDay(visible, (item) => boundsDay(item.debut, item.fin))) {
            const group = dateGroup(byId("collectivite-results"), day);
            for (const item of items) {
              const { card, details } = resultCard(item.commune, item.titre);
              line(details, item.lieu ? `Lieu indiqué : ${item.lieu}` : "Lieu précis à confirmer auprès de la source.");
              line(details, `Bornes indiquées : ${item.debut} — ${item.fin}`);
              line(details, `${item.auteur} · Mise à jour${item.miseAJourDuJeu ? " du jeu" : ""} : ${item.miseAJour} · ${licenses[query.source]}`).className = "event-attribution";
              const source = line(details, "");
              link(source, item.lien, "Consulter la source");
              addToPersonalAgenda(card, item.titre, item.commune, day);
              appendResult(group, card, ++position);
            }
          }
          setPages("collectivite", data);
          showSearchStatus(byId("collectivite-status"));
        } catch (error) {
          if (revision === collectivityRevision) {
            console.error("Recherche de collectivité impossible.", error);
            byId("collectivite-status").textContent = "La source est indisponible ou inaccessible depuis ce navigateur. Réessayez plus tard.";
            showSearchStatus(byId("collectivite-status"));
          }
        } finally {
          if (revision === collectivityRevision) {
            collectivityController = null;
            collectivityLoading = false;
            byId("collectivite-form").querySelector("button").disabled = false;
          }
        }
      }
      function invalidateCollectivity() {
        if (!collectivityLoading && !collectivityQuery) return;
        collectivityRevision++;
        if (collectivityController) collectivityController.abort();
        collectivityController = null;
        collectivityLoading = false;
        byId("collectivite-form").querySelector("button").disabled = false;
        collectivityQuery = null;
        byId("collectivite-results").replaceChildren();
        byId("collectivite-pages").hidden = true;
        byId("collectivite-status").textContent = "Les critères ont changé. Lancez une nouvelle recherche.";
      }
      byId("collectivite-city").addEventListener("input", invalidateCollectivity);
      for (const id of ["collectivite-source", "collectivite-type"]) {
        byId(id).addEventListener("change", invalidateCollectivity);
      }
      byId("collectivite-form").addEventListener("submit", (event) => {
        event.preventDefault();
        const commune = byId("collectivite-city").value.trim();
        if (!validPlace(commune)) {
          byId("collectivite-status").textContent = "Indiquez un nom de commune valide.";
          return;
        }
        searchLocal({
          source: byId("collectivite-source").value,
          commune,
          type: byId("collectivite-type").value,
          page: 1
        });
      });
      byId("collectivite-previous").addEventListener("click", () => searchLocal({ ...collectivityQuery, page: collectivityQuery.page - 1 }));
      byId("collectivite-next").addEventListener("click", () => searchLocal({ ...collectivityQuery, page: collectivityQuery.page + 1 }));
      var groups = [...document.querySelectorAll(".agenda-links-group")];
      for (const group of groups) {
        const name = group.querySelector("h3").textContent;
        byId("links-group").add(new Option(name, name));
      }
      function filterLinks() {
        const query = normalize(byId("links-query").value);
        const department = [...departments.options].find((option) => option.value && normalize(option.value) === query);
        const departmentName = department ? department.textContent.replace(/^[^—]+—\s*/u, "") : "";
        const search = department ? normalize(departmentName) : query;
        const selected = groups.find((group) => normalize(group.querySelector("h3").textContent) === search);
        byId("links-group").value = selected ? selected.querySelector("h3").textContent : "";
        let count = 0;
        for (const group of groups) {
          let groupCount = 0;
          const matchesGroup = search && normalize(group.querySelector("h3").textContent) === search;
          for (const item of group.querySelectorAll("li")) {
            const territory = normalize(item.querySelector("a").textContent.split(":")[0]);
            const matchesDepartment = department && (territory === search || (item.dataset.departments || "").split(" ").includes(department.value));
            item.hidden = department ? !matchesGroup && !matchesDepartment : selected ? !matchesGroup : !normalize(item.textContent).includes(search);
            if (!item.hidden) groupCount++;
          }
          group.hidden = groupCount === 0;
          count += groupCount;
        }
        byId("links-status").textContent = !query ? `${count} liens affichés.` : `${department ? `Département : ${departmentName}. ` : ""}${count ? `${count} lien(s) correspondant(s).` : "Aucun lien correspondant. Essayez un territoire plus large."}`;
      }
      var previousLinksQuery = null;
      function forgetPreviousLinksQuery() {
        previousLinksQuery = null;
        byId("links-restore").hidden = true;
      }
      byId("commune-agenda-links").addEventListener("click", () => {
        if (!selectedCommune || !selectedCommune.departement) return;
        const query = byId("links-query");
        if (normalize(query.value) && normalize(query.value) !== normalize(selectedCommune.departement) && !window.confirm("Remplacer le filtre des liens en cours par le département de cette commune ?")) return;
        if (normalize(query.value) !== normalize(selectedCommune.departement)) {
          previousLinksQuery = query.value;
          byId("links-restore").hidden = false;
        }
        query.value = selectedCommune.departement;
        filterLinks();
        byId("agenda-links-panel").open = true;
        query.focus();
      });
      byId("links-restore").addEventListener("click", () => {
        if (previousLinksQuery === null) return;
        byId("links-query").value = previousLinksQuery;
        forgetPreviousLinksQuery();
        filterLinks();
        byId("links-query").focus();
      });
      byId("links-query").addEventListener("input", () => {
        forgetPreviousLinksQuery();
        filterLinks();
      });
      byId("links-group").addEventListener("change", () => {
        forgetPreviousLinksQuery();
        byId("links-query").value = byId("links-group").value;
        filterLinks();
      });
      byId("links-clear").addEventListener("click", () => {
        forgetPreviousLinksQuery();
        byId("links-query").value = "";
        filterLinks();
      });
      document.querySelector('a[href="#proposer-evenement"]').addEventListener("click", () => {
        byId("proposal-panel").open = true;
      });
      byId("event-proposal").addEventListener("input", () => {
        byId("proposal-send").hidden = true;
        byId("proposal-status").textContent = "";
      });
      byId("event-proposal").addEventListener("submit", (event) => {
        event.preventDefault();
        const fields = ["proposal-title", "proposal-city", "proposal-date", "proposal-place"];
        const values = fields.map((id) => byId(id).value.trim());
        const missing = values.findIndex((value) => !value);
        if (missing !== -1) {
          byId("proposal-status").textContent = "Complétez les champs obligatoires.";
          byId(fields[missing]).focus();
          return;
        }
        const [title, city, date, place] = values;
        if (!validDate(date)) {
          byId("proposal-status").textContent = "Indiquez une date valide.";
          byId("proposal-date").focus();
          return;
        }
        const description = byId("proposal-description").value.trim();
        const body = [
          `Événement : ${title}`,
          `Commune : ${city}`,
          `Date : ${date}`,
          `Lieu : ${place}`,
          ...description ? [`Précisions : ${description}`] : []
        ].join("\r\n");
        byId("proposal-email").href = `mailto:mail@generation-liaison.fr?subject=${encodeURIComponent("Proposition d’événement")}&body=${encodeURIComponent(body)}`;
        byId("proposal-send").hidden = false;
        byId("proposal-status").textContent = "E-mail prêt à être ouvert.";
        byId("proposal-email").focus();
      });
      for (const [id, slotId] of [
        ["publicite-apres-recherche", ADSENSE_SLOTS.afterSearch],
        ["publicite-entre-agendas", ADSENSE_SLOTS.betweenAgendas],
        ["publicite-apres-agendas", ADSENSE_SLOTS.afterAgendas]
      ]) {
        adsense.mount(byId(id), slotId);
      }
    }
  });
  require_public();
})();
