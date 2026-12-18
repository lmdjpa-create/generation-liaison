(function (root, factory) {
  const catalog = factory();
  if (typeof module === 'object' && module.exports) module.exports = catalog;
  else root.GenerationLiaisonDiscoveryCatalog = catalog;
})(globalThis, function () {
  const recettes = [
    ['Omelette aux courgettes', 'Pour 2 personnes : 3 œufs, 1 courgette, 1 cuillère à café d’huile.\nCoupez la courgette en dés et faites-la revenir 8 minutes. Battez les œufs, versez-les dans la poêle et laissez cuire jusqu’à ce que l’omelette soit bien prise.'],
    ['Soupe de carottes et pommes de terre', 'Pour 2 personnes : 3 carottes, 1 pomme de terre, 500 ml d’eau.\nÉpluchez et coupez les légumes. Faites-les cuire dans l’eau environ 20 minutes, jusqu’à ce qu’ils soient tendres, puis mixez.'],
    ['Pâtes aux tomates et au basilic', 'Pour 2 personnes : 150 g de pâtes, 2 tomates, un peu de basilic et d’huile d’olive.\nFaites cuire les pâtes selon le paquet. Faites revenir les tomates coupées 10 minutes avec l’huile, puis mélangez aux pâtes et ajoutez le basilic.'],
    ['Compote pomme-poire', 'Pour 2 personnes : 2 pommes, 1 poire, 2 cuillères à soupe d’eau.\nÉpluchez et coupez les fruits. Faites-les cuire à couvert avec l’eau 15 minutes à feu doux, puis écrasez-les à la fourchette.'],
    ['Riz aux petits pois et carottes', 'Pour 2 personnes : 120 g de riz, 1 carotte, 100 g de petits pois surgelés.\nFaites cuire le riz selon le paquet. Coupez la carotte en petits dés et faites-la cuire avec les petits pois dans l’eau bouillante environ 10 minutes. Égouttez et mélangez.'],
    ['Pommes de terre au fromage blanc', 'Pour 2 personnes : 2 pommes de terre, 100 g de fromage blanc, ciboulette.\nFaites cuire les pommes de terre dans l’eau 25 à 30 minutes, jusqu’à ce qu’elles soient tendres. Mélangez le fromage blanc avec la ciboulette et servez avec les pommes de terre.'],
    ['Poêlée de haricots blancs à la tomate', 'Pour 2 personnes : 250 g de haricots blancs en conserve égouttés, 2 tomates, 1 cuillère à café d’huile.\nRincez les haricots. Faites cuire les tomates coupées dans l’huile 10 minutes, ajoutez les haricots et réchauffez 5 minutes.'],
    ['Salade de lentilles et tomates', 'Pour 2 personnes : 200 g de lentilles cuites, 2 tomates et un peu d’huile d’olive.\nRincez les lentilles, coupez les tomates en petits morceaux et mélangez avec l’huile.'],
    ['Velouté de courgettes', 'Pour 2 personnes : 2 courgettes, 1 pomme de terre et 500 ml d’eau.\nCoupez les légumes, faites-les cuire dans l’eau environ 20 minutes jusqu’à ce qu’ils soient tendres, puis mixez.'],
    ['Semoule aux légumes', 'Pour 2 personnes : 120 g de semoule, 1 carotte et 1 courgette.\nFaites cuire les légumes coupés dans l’eau jusqu’à ce qu’ils soient tendres. Préparez la semoule selon le paquet, puis mélangez.'],
    ['Poêlée de champignons', 'Pour 2 personnes : 250 g de champignons, une cuillère à café d’huile et du persil.\nNettoyez et coupez les champignons. Faites-les cuire à la poêle avec l’huile jusqu’à ce qu’ils soient tendres, puis ajoutez le persil.'],
    ['Salade de riz aux petits pois', 'Pour 2 personnes : 120 g de riz, 100 g de petits pois et un peu d’huile d’olive.\nFaites cuire séparément le riz et les petits pois selon les indications des paquets. Laissez tiédir et mélangez avec l’huile.']
  ];
  const desserts = [
    recettes[3],
    ['Yaourt aux fruits', 'Pour 2 personnes : 2 yaourts nature, 1 pomme et 1 poire.\nLavez et coupez les fruits en petits morceaux, puis répartissez-les sur les yaourts.'],
    ['Bananes à la cannelle', 'Pour 2 personnes : 2 bananes et une pincée de cannelle.\nCoupez les bananes en rondelles, réchauffez-les quelques minutes à feu doux et ajoutez la cannelle.'],
    ['Pomme au four', 'Pour 2 personnes : 2 pommes et 2 cuillères à soupe d’eau.\nRetirez les cœurs, ajoutez l’eau et faites cuire au four à 180 °C environ 25 minutes, jusqu’à ce que les pommes soient tendres.'],
    ['Salade de pommes et poires', 'Pour 2 personnes : 1 pomme et 1 poire.\nLavez, épluchez si nécessaire et coupez les fruits en petits morceaux avant de les mélanger.'],
    ['Poire à la cannelle', 'Pour 2 personnes : 2 poires, un peu d’eau et une pincée de cannelle.\nÉpluchez et coupez les poires. Faites-les cuire à couvert avec un peu d’eau jusqu’à ce qu’elles soient tendres, puis ajoutez la cannelle.'],
    ['Fromage blanc à la banane', 'Pour 2 personnes : 2 portions de fromage blanc et 1 banane.\nÉpluchez et écrasez la banane, puis répartissez-la sur le fromage blanc.'],
    ['Compote de pommes', 'Pour 2 personnes : 2 pommes et 2 cuillères à soupe d’eau.\nÉpluchez et coupez les pommes. Faites-les cuire à couvert avec l’eau jusqu’à ce qu’elles soient tendres, puis écrasez-les.'],
    ['Yaourt à la poire', 'Pour 2 personnes : 2 yaourts nature et 1 poire.\nLavez et épluchez la poire, coupez-la en petits morceaux puis répartissez-la sur les yaourts.']
  ];
  const photosNature = [
    ['printemps', 'Des fleurs au printemps'], ['ete', 'Un paysage d’été'],
    ['automne', 'Un paysage d’automne'], ['hiver', 'Un paysage d’hiver']
  ];
  const photosAnimaux = [
    ['chat', 'Un chat'], ['chien', 'Un chien'], ['cheval', 'Un cheval'], ['mouton', 'Un mouton']
  ];
  const photosAutres = [
    ['pomme', 'Une pomme'], ['banane', 'Une banane'], ['orange', 'Une orange'], ['fraise', 'Une fraise'],
    ['chapeau', 'Un chapeau'], ['gants', 'Des gants'], ['chaussures', 'Des chaussures'], ['echarpe', 'Une écharpe']
  ];
  const musiques = [
    ['Valse de Chopin', 'https://commons.wikimedia.org/wiki/File:Chopin_-_Waltz_in_A-flat_major,_Op._64_No._3.oga'],
    ['Nicaragua, au piano', 'https://commons.wikimedia.org/wiki/File:Nicaragua_(himno).opus'],
    ['Beethoven : Clair de lune, premier mouvement', 'https://archive.org/details/Antonio11BeethovenSonatas/LudwigVanBeethovenOp27N2M1.mp3'],
    ['Beethoven : Clair de lune, deuxième mouvement', 'https://archive.org/details/Antonio11BeethovenSonatas/LudwigVanBeethovenOp27N2M2.mp3'],
    ['Beethoven : Clair de lune, troisième mouvement', 'https://archive.org/details/Antonio11BeethovenSonatas/LudwigVanBeethovenOp27N2M3.mp3'],
    ['Chopin : Grande valse brillante', 'https://archive.org/details/Antonio11Chopin/FredericChopinValseOp18.mp3'],
    ['Chopin : Valse op. 34 no 1', 'https://archive.org/details/Antonio11Chopin/FredericChopinValseOp34N1.mp3'],
    ['Chopin : Valse op. 64 no 1', 'https://archive.org/details/Antonio11Chopin/FredericChopinValseOp64N1.mp3'],
    ['Chopin : Polonaise op. 53', 'https://archive.org/details/Antonio11Chopin/FredericChopinOp53.mp3']
  ];
  function identifier(type, item) {
    if (type === 'photo') return item[0];
    return item[0].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }
  const all = {
    recette: [...recettes, ...desserts.slice(1)],
    photo: [...photosNature, ...photosAnimaux, ...photosAutres],
    musique: musiques
  };
  return { recettes, desserts, photosNature, photosAnimaux, photosAutres, musiques, identifier, all };
});
