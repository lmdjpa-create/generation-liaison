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
    ['Salade de riz aux petits pois', 'Pour 2 personnes : 120 g de riz, 100 g de petits pois et un peu d’huile d’olive.\nFaites cuire séparément le riz et les petits pois selon les indications des paquets. Laissez tiédir et mélangez avec l’huile.'],
    ['Omelette aux épinards', 'Pour 2 personnes : 3 œufs, 150 g d’épinards et 1 cuillère à café d’huile.\nFaites cuire les épinards dans l’huile jusqu’à ce qu’ils soient tendres. Ajoutez les œufs battus et faites cuire jusqu’à ce qu’ils soient bien pris.'],
    ['Soupe de poireaux et pommes de terre', 'Pour 2 personnes : 1 poireau, 2 pommes de terre et 600 ml d’eau.\nLavez et coupez les légumes. Faites-les cuire dans l’eau environ 25 minutes, jusqu’à ce qu’ils soient tendres, puis mixez.'],
    ['Salade de pois chiches au concombre', 'Pour 2 personnes : 250 g de pois chiches en conserve égouttés, 1 concombre et 1 cuillère à soupe d’huile d’olive.\nRincez les pois chiches. Lavez et coupez le concombre, puis mélangez le tout avec l’huile.'],
    ['Riz aux courgettes', 'Pour 2 personnes : 120 g de riz, 1 courgette et 1 cuillère à café d’huile.\nFaites cuire le riz selon le paquet. Coupez la courgette en dés, faites-la revenir dans l’huile jusqu’à ce qu’elle soit tendre, puis mélangez.'],
    ['Pâtes aux champignons', 'Pour 2 personnes : 150 g de pâtes, 200 g de champignons et 2 cuillères à soupe de crème.\nFaites cuire les pâtes selon le paquet. Faites cuire les champignons émincés dans une poêle jusqu’à ce qu’ils soient tendres, ajoutez la crème et mélangez aux pâtes.'],
    ['Lentilles aux carottes', 'Pour 2 personnes : 250 g de lentilles cuites, 2 carottes et 1 cuillère à café d’huile.\nÉpluchez et coupez les carottes en dés. Faites-les cuire dans l’eau jusqu’à ce qu’elles soient tendres, puis égouttez et réchauffez-les avec les lentilles et l’huile.'],
    ['Purée de patate douce', 'Pour 2 personnes : 1 grosse patate douce, 2 cuillères à soupe de lait et 1 cuillère à café d’huile.\nÉpluchez et coupez la patate douce. Faites-la cuire dans l’eau jusqu’à ce qu’elle soit tendre, égouttez puis écrasez avec le lait et l’huile.'],
    ['Chou-fleur au fromage', 'Pour 2 personnes : 400 g de chou-fleur et 40 g de fromage râpé.\nFaites cuire le chou-fleur à la vapeur ou dans l’eau jusqu’à ce qu’il soit tendre. Déposez-le dans un plat, ajoutez le fromage et passez au four à 180 °C environ 10 minutes.'],
    ['Pommes de terre aux haricots verts', 'Pour 2 personnes : 2 pommes de terre, 200 g de haricots verts et 1 cuillère à café d’huile.\nFaites cuire séparément les pommes de terre coupées et les haricots dans l’eau jusqu’à ce qu’ils soient tendres. Égouttez et servez avec l’huile.'],
    ['Semoule aux pois chiches', 'Pour 2 personnes : 120 g de semoule, 200 g de pois chiches en conserve égouttés et 1 tomate.\nPréparez la semoule selon le paquet. Rincez les pois chiches, réchauffez-les avec la tomate coupée et servez sur la semoule.'],
    ['Salade de betterave et pomme', 'Pour 2 personnes : 1 betterave cuite, 1 pomme et 1 cuillère à soupe de yaourt nature.\nCoupez la betterave et la pomme lavée en petits dés. Mélangez avec le yaourt et servez.'],
    ['Velouté de potiron', 'Pour 2 personnes : 400 g de potiron épluché, 1 pomme de terre et 500 ml d’eau.\nCoupez les légumes en morceaux. Faites-les cuire dans l’eau environ 20 minutes, jusqu’à ce qu’ils soient tendres, puis mixez.'],
    ['Pâtes au brocoli', 'Pour 2 personnes : 150 g de pâtes, 250 g de brocoli et 1 cuillère à soupe d’huile d’olive.\nFaites cuire les pâtes selon le paquet et le brocoli séparément jusqu’à ce qu’il soit tendre. Égouttez et mélangez avec l’huile.'],
    ['Gratin de courgettes', 'Pour 2 personnes : 2 courgettes, 2 cuillères à soupe de crème et 40 g de fromage râpé.\nCoupez les courgettes en rondelles fines. Placez-les dans un plat avec la crème et le fromage, puis faites cuire au four à 180 °C environ 30 minutes, jusqu’à ce qu’elles soient tendres.'],
    ['Riz aux tomates', 'Pour 2 personnes : 120 g de riz, 2 tomates et 1 cuillère à café d’huile.\nFaites cuire le riz selon le paquet. Faites revenir les tomates coupées dans l’huile environ 10 minutes, puis mélangez au riz.'],
    ['Salade de pâtes aux carottes', 'Pour 2 personnes : 150 g de pâtes, 2 carottes et 1 cuillère à soupe d’huile d’olive.\nFaites cuire les pâtes selon le paquet. Faites cuire les carottes coupées jusqu’à ce qu’elles soient tendres, égouttez et mélangez avec les pâtes et l’huile.'],
    ['Haricots rouges au maïs', 'Pour 2 personnes : 200 g de haricots rouges et 100 g de maïs en conserve égouttés, 1 tomate et 1 cuillère à café d’huile.\nRincez les haricots et le maïs. Faites cuire la tomate coupée dans l’huile, ajoutez les conserves et réchauffez quelques minutes.'],
    ['Poireaux fondants à la crème', 'Pour 2 personnes : 2 poireaux, 2 cuillères à soupe de crème et 1 cuillère à café d’huile.\nLavez et émincez les poireaux. Faites-les cuire à couvert avec l’huile et un peu d’eau jusqu’à ce qu’ils soient fondants, puis ajoutez la crème.'],
    ['Polenta aux tomates', 'Pour 2 personnes : 120 g de polenta, 2 tomates et 1 cuillère à café d’huile.\nPréparez la polenta selon le paquet. Faites revenir les tomates coupées dans l’huile environ 10 minutes et servez-les sur la polenta.'],
    ['Purée de carottes et pommes de terre', 'Pour 2 personnes : 3 carottes, 2 pommes de terre et 2 cuillères à soupe de lait.\nÉpluchez et coupez les légumes. Faites-les cuire dans l’eau jusqu’à ce qu’ils soient tendres, égouttez puis écrasez avec le lait.']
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
    ['Yaourt à la poire', 'Pour 2 personnes : 2 yaourts nature et 1 poire.\nLavez et épluchez la poire, coupez-la en petits morceaux puis répartissez-la sur les yaourts.'],
    ['Compote de poires', 'Pour 2 personnes : 3 poires et 2 cuillères à soupe d’eau.\nÉpluchez et coupez les poires. Faites-les cuire à couvert avec l’eau environ 15 minutes, jusqu’à ce qu’elles soient tendres, puis écrasez-les.'],
    ['Pommes à la cannelle', 'Pour 2 personnes : 2 pommes, 2 cuillères à soupe d’eau et une pincée de cannelle.\nÉpluchez et coupez les pommes. Faites-les cuire à couvert avec l’eau jusqu’à ce qu’elles soient tendres, puis ajoutez la cannelle.'],
    ['Fromage blanc aux fraises', 'Pour 2 personnes : 200 g de fromage blanc et 150 g de fraises.\nLavez et équeutez les fraises, coupez-les en morceaux et répartissez-les sur le fromage blanc.'],
    ['Salade de banane et orange', 'Pour 2 personnes : 1 banane et 1 orange.\nÉpluchez les fruits, retirez les pépins de l’orange et coupez-les en petits morceaux avant de les mélanger.'],
    ['Poires au four', 'Pour 2 personnes : 2 poires et 2 cuillères à soupe d’eau.\nCoupez les poires en deux et retirez les cœurs. Déposez-les dans un plat avec l’eau et faites cuire à 180 °C environ 25 minutes, jusqu’à ce qu’elles soient tendres.'],
    ['Yaourt à la banane', 'Pour 2 personnes : 2 yaourts nature et 1 banane.\nÉpluchez la banane, coupez-la en rondelles et répartissez-la sur les yaourts.'],
    ['Compote pomme-banane', 'Pour 2 personnes : 2 pommes, 1 banane et 2 cuillères à soupe d’eau.\nÉpluchez et coupez les fruits. Faites cuire les pommes à couvert avec l’eau jusqu’à ce qu’elles soient tendres, ajoutez la banane puis écrasez.'],
    ['Fraises au yaourt', 'Pour 2 personnes : 150 g de fraises et 2 yaourts nature.\nLavez et équeutez les fraises, coupez-les en morceaux et mélangez-les aux yaourts.'],
    ['Semoule au lait', 'Pour 2 personnes : 40 g de semoule fine, 400 ml de lait et 1 cuillère à café de sucre.\nPortez le lait à frémissement. Ajoutez la semoule et le sucre, puis remuez à feu doux selon le temps indiqué sur le paquet. Servez tiède.'],
    ['Pomme et poire au four', 'Pour 2 personnes : 1 pomme, 1 poire et 2 cuillères à soupe d’eau.\nCoupez les fruits en morceaux et retirez les cœurs. Placez-les dans un plat avec l’eau et faites cuire à 180 °C environ 25 minutes, jusqu’à ce qu’ils soient tendres.']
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
  function recipeIllustration(item) {
    return `/recipe-images/${identifier('recette', item)}.jpg`;
  }
  const all = {
    recette: [...recettes, ...desserts.slice(1)],
    photo: [...photosNature, ...photosAnimaux, ...photosAutres],
    musique: musiques
  };
  return { recettes, desserts, photosNature, photosAnimaux, photosAutres, musiques, identifier, recipeIllustration, all };
});
