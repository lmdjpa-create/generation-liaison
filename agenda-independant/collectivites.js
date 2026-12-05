'use strict';

const sources = {
  nantes: {
    name: 'Nantes Métropole',
    base: 'https://data.nantesmetropole.fr',
    dataset: '244400404_agenda-evenements-nantes-metropole_v3',
    city: 'ville',
    tags: 'types_libelles',
    title: 'nom',
    end: 'date',
    fields: 'nom,ville,date,modification,lieu,adresse,lien_agenda'
  },
  paris: {
    name: 'Ville de Paris',
    base: 'https://opendata.paris.fr',
    dataset: 'que-faire-a-paris-',
    city: 'address_city',
    tags: 'qfap_tags',
    title: 'title',
    end: 'date_end',
    fields: 'title,address_city,date_start,date_end,updated_at,address_name,address_street,url'
  },
  bordeaux: {
    name: 'Bordeaux Métropole',
    base: 'https://datahub.bordeaux-metropole.fr',
    dataset: 'met_agenda',
    city: 'location_city',
    tags: 'keywords_fr',
    title: 'title_fr',
    end: 'lastdate_end',
    fields: 'uid,title_fr,location_city,firstdate_begin,lastdate_end,updatedat,location_name,location_address,originagenda_title'
  },
  orleans: {
    name: 'Orléans Métropole',
    base: 'https://data.orleans-metropole.fr',
    dataset: 'agenda-orleans-metropole',
    city: 'location_city',
    tags: 'keywords_fr',
    title: 'title_fr',
    end: 'lastdate_end',
    fields: 'uid,title_fr,location_city,firstdate_begin,lastdate_end,updatedat,location_name,location_address,originagenda_title,canonicalurl'
  },
  clermont: {
    name: 'Clermont Auvergne Métropole',
    base: 'https://opendata.clermontmetropole.eu',
    dataset: 'agenda-vcf',
    city: 'localisation_adresse_commune_nom',
    tags: 'informationsfeteetmanifestation_categories_item_libellefr',
    title: 'nom',
    end: 'ouverture_datefin',
    fields: 'id,nom,gestion_datemodification,gestion_membreproprietaire_nom,localisation_adresse_commune_nom,localisation_adresse_nomdulieu,localisation_adresse_adresse1,ouverture_datedebut,ouverture_datefin'
  },
  occitanie: {
    name: 'Région Occitanie',
    base: 'https://data.laregion.fr',
    dataset: 'agendas-participatif-des-sorties-en-occitanie',
    city: 'commune',
    tags: 'thematique',
    title: 'titre',
    end: 'date_fin',
    fields: 'titre,commune,date_debut,date_fin,adresse,url'
  },
  frontonnais: {
    name: 'Communauté de communes du Frontonnais',
    base: 'https://data.haute-garonne.fr',
    dataset: 'agenda-du-frontonnais',
    city: 'location_city',
    tags: 'keywords_fr',
    title: 'title_fr',
    end: 'lastdate_end',
    fields: 'uid,title_fr,location_city,firstdate_begin,lastdate_end,updatedat,location_name,location_address,originagenda_title,canonicalurl'
  },
  auterivain: {
    name: 'Communauté de communes du Bassin Auterivain',
    base: 'https://data.haute-garonne.fr',
    dataset: 'agenda-du-bassin-auterivain',
    city: 'location_city',
    tags: 'keywords_fr',
    title: 'title_fr',
    end: 'lastdate_end',
    fields: 'uid,title_fr,location_city,firstdate_begin,lastdate_end,updatedat,location_name,location_address,originagenda_title,canonicalurl'
  },
  hautegaronne: {
    name: 'Département de la Haute-Garonne',
    base: 'https://data.haute-garonne.fr',
    dataset: 'evenements-publics',
    city: 'location_city',
    tags: 'keywords_fr',
    title: 'title_fr',
    end: 'lastdate_end',
    fields: 'uid,title_fr,location_city,firstdate_begin,lastdate_end,updatedat,location_name,location_address,originagenda_title,canonicalurl'
  },
  paysdelaloire: {
    name: 'Région des Pays de la Loire',
    base: 'https://data.paysdelaloire.fr',
    dataset: 'agenda-culture-de-la-region-des-pays-de-la-loire',
    city: 'location_city',
    tags: 'keywords_fr',
    title: 'title_fr',
    end: 'lastdate_end',
    fields: 'uid,title_fr,location_city,firstdate_begin,lastdate_end,updatedat,location_name,location_address,origin_title,canonicalurl'
  }
};

const text = value => typeof value === 'string' && value.trim().length <= 500 && !/[\u0000-\u001f\u007f]/u.test(value) ? value.trim() : '';

function safeLink(value, hosts, fallback) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && hosts.includes(url.hostname) && !url.username && !url.password && !url.port) return url.href;
  } catch {}
  return fallback;
}

async function fetchJson(url, fetchImpl, limit) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
  if (!response.ok) throw new Error(`Source indisponible : HTTP ${response.status}`);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error('Réponse de la source trop volumineuse.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function searchCollectivite(source, commune, { type = 'tous', page = 1, upcoming = false, fetchImpl = fetch } = {}) {
  const config = sources[source];
  if (!config) throw new Error('Source inconnue.');
  const datasetApi = new URL(`/api/explore/v2.1/catalog/datasets/${config.dataset}`, config.base);
  const url = new URL(`${datasetApi.href}/records`);
  let where = `search(${config.city}, ${JSON.stringify(commune)})`;
  if (type === 'brocante') {
    where += ` AND (search(${config.tags}, "brocante") OR search(${config.tags}, "vide-grenier") OR search(${config.title}, "brocante") OR search(${config.title}, "vide-grenier"))`;
  }
  if (upcoming) {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    where += ` AND ${config.end} >= date'${today}'`;
    url.searchParams.set('order_by', `${config.end} ASC`);
  }
  url.searchParams.set('where', where);
  url.searchParams.set('select', config.fields);
  url.searchParams.set('limit', '25');
  url.searchParams.set('offset', String((page - 1) * 25));
  const [data, metadata] = await Promise.all([
    fetchJson(url, fetchImpl, 1024 * 1024),
    source === 'occitanie' ? fetchJson(datasetApi, fetchImpl, 1024 * 1024) : null
  ]);
  const datasetUpdated = source === 'occitanie' ? text(metadata?.metas?.default?.data_processed) : '';
  if (source === 'occitanie' && (!datasetUpdated || Number.isNaN(Date.parse(datasetUpdated)))) {
    throw new Error('Date de mise à jour du jeu absente.');
  }
  if (!Number.isInteger(data.total_count) || data.total_count < 0 || !Array.isArray(data.results) || data.results.length > 25) {
    throw new Error('Format de la source inattendu.');
  }
  const datasetUrl = `${config.base}/explore/dataset/${config.dataset}/`;
  const results = [];
  let ignored = 0;
  for (const record of data.results) {
    if (!record || typeof record !== 'object') { ignored++; continue; }
    let titre, ville, lieu, debut, fin, updated, link, auteur;
    if (source === 'nantes') {
      titre = text(record.nom); ville = text(record.ville); lieu = [text(record.lieu), text(record.adresse)].filter(Boolean).join(' — ');
      debut = text(record.date); fin = debut; updated = text(record.modification);
      link = safeLink(record.lien_agenda, ['openagenda.com'], datasetUrl);
      auteur = 'Nantes Métropole';
    } else if (source === 'paris') {
      titre = text(record.title); ville = text(record.address_city); lieu = [text(record.address_name), text(record.address_street)].filter(Boolean).join(' — ');
      debut = text(record.date_start); fin = text(record.date_end); updated = text(record.updated_at);
      link = safeLink(record.url, ['www.paris.fr', 'paris.fr'], datasetUrl);
      auteur = 'Ville de Paris';
    } else if (source === 'occitanie') {
      titre = text(record.titre); ville = text(record.commune); lieu = text(record.adresse);
      debut = text(record.date_debut); fin = text(record.date_fin); updated = datasetUpdated;
      link = safeLink(record.url, ['www.laregion.fr', 'laregion.fr'], datasetUrl);
      auteur = 'Région Occitanie';
    } else if (source === 'clermont') {
      titre = text(record.nom); ville = text(record.localisation_adresse_commune_nom);
      lieu = [text(record.localisation_adresse_nomdulieu), text(record.localisation_adresse_adresse1)].filter(Boolean).join(' — ');
      debut = text(record.ouverture_datedebut); fin = text(record.ouverture_datefin);
      updated = text(record.gestion_datemodification); auteur = text(record.gestion_membreproprietaire_nom);
      const datasetLink = new URL(datasetUrl);
      if (typeof record.id === 'string' && /^\d{1,20}$/u.test(record.id)) datasetLink.searchParams.set('refine.id', record.id);
      link = datasetLink.href;
    } else {
      titre = text(record.title_fr); ville = text(record.location_city); lieu = [text(record.location_name), text(record.location_address)].filter(Boolean).join(' — ');
      debut = text(record.firstdate_begin); fin = text(record.lastdate_end); updated = text(record.updatedat);
      const datasetLink = new URL(datasetUrl);
      if (typeof record.uid === 'string' && /^\d{1,20}$/u.test(record.uid)) datasetLink.searchParams.set('refine.uid', record.uid);
      link = source === 'orleans' || source === 'frontonnais' || source === 'auterivain' || source === 'hautegaronne' || source === 'paysdelaloire'
        ? safeLink(record.canonicalurl, ['openagenda.com'], datasetLink.href)
        : datasetLink.href;
      auteur = text(source === 'paysdelaloire' ? record.origin_title : record.originagenda_title);
    }
    if (!titre || !ville || !debut || !fin || !updated || !auteur) { ignored++; continue; }
    results.push({ titre, commune: ville, lieu, debut, fin, miseAJour: updated, miseAJourDuJeu: source === 'occitanie', auteur, lien: link });
  }
  return { results, total: data.total_count, ignored, page };
}

module.exports = { searchCollectivite, sources };
