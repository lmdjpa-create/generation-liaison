(function (root, factory) {
  const catalog = typeof module === 'object' && module.exports
    ? require('./discovery-catalog')
    : root.GenerationLiaisonDiscoveryCatalog;
  const guide = factory(catalog);
  if (typeof module === 'object' && module.exports) module.exports = guide;
  else root.GenerationLiaisonRecipeGuide = guide;
})(globalThis, function (catalog) {
  function fiche(ingredients, preparation, cuisson, ustensiles, conseil) {
    return { ingredients, preparation, cuisson, ustensiles, conseil };
  }

  const recipes = {
    'Omelette aux courgettes': fiche(
      ['3 œufs', '1 courgette', '1 cuillère à café d’huile'], '10 min', '12 à 15 min',
      'Une planche, un couteau, un bol, une fourchette et une poêle.',
      'Coupez la courgette en petits dés pour qu’elle cuise régulièrement. Les œufs doivent être bien pris au centre.'),
    'Soupe de carottes et pommes de terre': fiche(
      ['3 carottes', '1 pomme de terre', '500 ml d’eau'], '10 min', '20 à 25 min',
      'Un épluche-légumes, un couteau, une casserole et un mixeur.',
      'Coupez les légumes de taille semblable. Laissez légèrement tiédir avant de mixer et éloignez-vous des projections.'),
    'Pâtes aux tomates et au basilic': fiche(
      ['150 g de pâtes sèches', '2 tomates', 'Quelques feuilles de basilic', '1 cuillère à café d’huile d’olive'], '10 min', '10 à 15 min',
      'Une casserole, une passoire, un couteau et une poêle.',
      'Commencez la sauce pendant la cuisson des pâtes. Ajoutez le basilic à la fin pour garder son parfum.'),
    'Compote pomme-poire': fiche(
      ['2 pommes', '1 poire', '2 cuillères à soupe d’eau'], '10 min', '15 à 20 min',
      'Un épluche-légumes, un couteau, une casserole avec couvercle et une fourchette.',
      'Remuez régulièrement et ajoutez un peu d’eau si les fruits attachent. Écrasez plus ou moins finement selon la texture souhaitée.'),
    'Riz aux petits pois et carottes': fiche(
      ['120 g de riz sec', '1 carotte', '100 g de petits pois surgelés'], '10 min', '10 à 20 min selon le riz',
      'Deux casseroles, une passoire, un épluche-légumes et un couteau.',
      'Faites cuire le riz et les légumes en même temps. Vérifiez la cuisson de la carotte avec la pointe d’un couteau.'),
    'Pommes de terre au fromage blanc': fiche(
      ['2 pommes de terre', '100 g de fromage blanc', 'Quelques brins de ciboulette'], '10 min', '25 à 30 min',
      'Une casserole, une passoire, un bol et une fourchette.',
      'Choisissez des pommes de terre de taille proche pour une cuisson régulière. Gardez le fromage blanc au frais jusqu’au service.'),
    'Poêlée de haricots blancs à la tomate': fiche(
      ['250 g de haricots blancs en conserve, poids égoutté', '2 tomates', '1 cuillère à café d’huile'], '10 min', '15 min',
      'Une passoire, un couteau et une poêle.',
      'Les haricots en conserve sont déjà cuits : rincez-les puis réchauffez-les doucement pour éviter de les écraser.'),
    'Salade de lentilles et tomates': fiche(
      ['200 g de lentilles déjà cuites', '2 tomates', '1 cuillère à café d’huile d’olive'], '10 min', 'Sans cuisson',
      'Une passoire, un couteau et un saladier.',
      'Utilisez des lentilles refroidies. Si elles sont en conserve, rincez-les et laissez-les bien s’égoutter.'),
    'Velouté de courgettes': fiche(
      ['2 courgettes', '1 pomme de terre', '500 ml d’eau'], '10 min', '20 à 25 min',
      'Un couteau, un épluche-légumes, une casserole et un mixeur.',
      'Réservez un peu de liquide avant de mixer, puis rajoutez-le progressivement pour obtenir la consistance voulue.'),
    'Semoule aux légumes': fiche(
      ['120 g de semoule à couscous sèche', '1 carotte', '1 courgette', 'Eau : quantité indiquée sur le paquet de semoule'], '10 min', '15 à 20 min',
      'Une casserole, un bol, une passoire et une fourchette.',
      'Coupez les légumes en petits dés. Égrenez la semoule à la fourchette après son temps de repos.'),
    'Poêlée de champignons': fiche(
      ['250 g de champignons', '1 cuillère à café d’huile', 'Quelques brins de persil'], '10 min', '8 à 10 min',
      'Un linge propre, un couteau et une poêle.',
      'Essuyez les champignons plutôt que de les laisser tremper. Attendez l’évaporation de leur eau avant d’ajouter le persil.'),
    'Salade de riz aux petits pois': fiche(
      ['120 g de riz sec', '100 g de petits pois', '1 cuillère à café d’huile d’olive'], '10 min', '10 à 20 min selon le riz',
      'Deux casseroles, une passoire et un saladier.',
      'Pour servir frais, refroidissez rapidement le riz dans un récipient peu profond puis placez-le au réfrigérateur.'),
    'Omelette aux épinards': fiche(
      ['3 œufs', '150 g d’épinards', '1 cuillère à café d’huile'], '10 min', '10 à 15 min',
      'Une poêle, un bol et une fourchette.',
      'Égouttez les épinards s’ils rendent beaucoup d’eau. L’omelette doit être cuite à cœur.'),
    'Soupe de poireaux et pommes de terre': fiche(
      ['1 poireau', '2 pommes de terre', '600 ml d’eau'], '10 min', '25 à 30 min',
      'Un couteau, une casserole et un mixeur.',
      'Lavez soigneusement entre les feuilles du poireau pour retirer la terre. Mixez prudemment lorsque les légumes sont tendres.'),
    'Salade de pois chiches au concombre': fiche(
      ['250 g de pois chiches en conserve, poids égoutté', '1 concombre', '1 cuillère à soupe d’huile d’olive'], '10 min', 'Sans cuisson',
      'Une passoire, un couteau et un saladier.',
      'Rincez bien les pois chiches. Épluchez le concombre si sa peau est épaisse et coupez-le en petits dés.'),
    'Riz aux courgettes': fiche(
      ['120 g de riz sec', '1 courgette', '1 cuillère à café d’huile'], '10 min', '10 à 20 min selon le riz',
      'Une casserole, une passoire, un couteau et une poêle.',
      'Lancez le riz avant de couper la courgette. Remuez les dés régulièrement pour une cuisson uniforme.'),
    'Pâtes aux champignons': fiche(
      ['150 g de pâtes sèches', '200 g de champignons', '2 cuillères à soupe de crème'], '10 min', '10 à 15 min',
      'Une casserole, une passoire et une poêle antiadhésive.',
      'Gardez quelques cuillères d’eau des pâtes pour détendre la sauce si elle devient trop épaisse.'),
    'Lentilles aux carottes': fiche(
      ['250 g de lentilles déjà cuites', '2 carottes', '1 cuillère à café d’huile'], '10 min', '15 à 20 min',
      'Un épluche-légumes, un couteau, une casserole et une passoire.',
      'Coupez les carottes en petits dés et vérifiez qu’elles sont tendres avant d’ajouter les lentilles déjà cuites.'),
    'Purée de patate douce': fiche(
      ['1 grosse patate douce', '2 cuillères à soupe de lait', '1 cuillère à café d’huile'], '10 min', '15 à 20 min',
      'Un épluche-légumes, un couteau, une casserole et une fourchette.',
      'Égouttez bien avant d’écraser. Ajoutez le lait progressivement pour ajuster la texture.'),
    'Chou-fleur au fromage': fiche(
      ['400 g de chou-fleur', '40 g de fromage râpé'], '10 min', '20 à 25 min',
      'Une casserole ou un panier vapeur, une passoire et un plat allant au four.',
      'Égouttez bien le chou-fleur avant de le mettre au four. Le fromage doit être fondu et les bouquets tendres.'),
    'Pommes de terre aux haricots verts': fiche(
      ['2 pommes de terre', '200 g de haricots verts', '1 cuillère à café d’huile'], '10 min', '15 à 20 min',
      'Un épluche-légumes, deux casseroles et une passoire.',
      'Coupez les pommes de terre en morceaux comparables et contrôlez séparément la tendreté des haricots.'),
    'Semoule aux pois chiches': fiche(
      ['120 g de semoule à couscous sèche', '200 g de pois chiches en conserve, poids égoutté', '1 tomate', 'Eau : quantité indiquée sur le paquet de semoule'], '10 min', '10 à 15 min',
      'Une passoire, une petite casserole, un bol et une fourchette.',
      'Égouttez et rincez les pois chiches avant de les réchauffer. Égrenez la semoule après son temps de repos.'),
    'Salade de betterave et pomme': fiche(
      ['1 betterave cuite', '1 pomme', '1 cuillère à soupe de yaourt nature'], '10 min', 'Sans cuisson',
      'Un couteau, une planche et un saladier.',
      'Coupez les deux ingrédients en dés de taille proche et incorporez le yaourt juste avant de servir.'),
    'Velouté de potiron': fiche(
      ['400 g de potiron déjà épluché', '1 pomme de terre', '500 ml d’eau'], '10 min', '20 à 25 min',
      'Un couteau, une casserole et un mixeur.',
      'Coupez le potiron en petits cubes pour faciliter la cuisson. Ajoutez le liquide progressivement au mixage si nécessaire.'),
    'Pâtes au brocoli': fiche(
      ['150 g de pâtes sèches', '250 g de brocoli', '1 cuillère à soupe d’huile d’olive'], '10 min', '10 à 15 min',
      'Deux casseroles, une passoire et un couteau.',
      'Séparez le brocoli en petits bouquets et vérifiez qu’ils sont tendres avant de les mélanger aux pâtes.'),
    'Gratin de courgettes': fiche(
      ['2 courgettes', '2 cuillères à soupe de crème', '40 g de fromage râpé'], '10 min', '30 à 40 min',
      'Un couteau, une planche et un plat allant au four.',
      'Coupez les rondelles finement et régulièrement. Si elles sont encore fermes après 30 minutes, prolongez la cuisson.'),
    'Riz aux tomates': fiche(
      ['120 g de riz sec', '2 tomates', '1 cuillère à café d’huile'], '10 min', '10 à 20 min selon le riz',
      'Une casserole, une passoire, un couteau et une poêle.',
      'Faites cuire les tomates pendant la cuisson du riz, puis mélangez juste avant de servir.'),
    'Salade de pâtes aux carottes': fiche(
      ['150 g de pâtes sèches', '2 carottes', '1 cuillère à soupe d’huile d’olive'], '10 min', '15 à 20 min',
      'Deux casseroles, une passoire, un épluche-légumes et un saladier.',
      'Pour servir froid, répartissez les aliments dans un récipient peu profond et réfrigérez-les rapidement après cuisson.'),
    'Haricots rouges au maïs': fiche(
      ['200 g de haricots rouges en conserve, poids égoutté', '100 g de maïs en conserve, poids égoutté', '1 tomate', '1 cuillère à café d’huile'], '10 min', '10 à 15 min',
      'Une passoire, un couteau et une poêle.',
      'Rincez séparément les conserves. Les haricots étant déjà cuits, il suffit de bien les réchauffer.'),
    'Poireaux fondants à la crème': fiche(
      ['2 poireaux', '2 cuillères à soupe de crème', '1 cuillère à café d’huile', '2 cuillères à soupe d’eau'], '10 min', '15 à 20 min',
      'Un couteau et une poêle avec couvercle.',
      'Lavez bien entre les feuilles, puis cuisez à feu doux et à couvert. Ajoutez un peu d’eau si les poireaux attachent.'),
    'Polenta aux tomates': fiche(
      ['120 g de polenta sèche', '2 tomates', '1 cuillère à café d’huile', 'Eau : quantité indiquée sur le paquet de polenta'], '10 min', '10 à 15 min selon la polenta',
      'Une casserole, une cuillère en bois, un couteau et une poêle.',
      'Versez la polenta en pluie et remuez selon les indications du paquet pour éviter les grumeaux.'),
    'Purée de carottes et pommes de terre': fiche(
      ['3 carottes', '2 pommes de terre', '2 cuillères à soupe de lait'], '10 min', '20 à 25 min',
      'Un épluche-légumes, un couteau, une casserole et une fourchette.',
      'Coupez les carottes plus finement si nécessaire ; vérifiez que les deux légumes sont bien tendres avant de les écraser.'),
    'Yaourt aux fruits': fiche(
      ['2 yaourts nature', '1 pomme', '1 poire'], '10 min', 'Sans cuisson',
      'Un couteau, une planche et deux bols.',
      'Gardez les yaourts au frais et coupez les fruits juste avant de servir. Retirez soigneusement les cœurs.'),
    'Bananes à la cannelle': fiche(
      ['2 bananes', '1 pincée de cannelle'], '5 min', '3 à 5 min',
      'Un couteau et une poêle antiadhésive.',
      'Chauffez à feu doux et retournez délicatement les rondelles pour qu’elles restent entières.'),
    'Pomme au four': fiche(
      ['2 pommes', '2 cuillères à soupe d’eau'], '10 min', '25 à 35 min',
      'Un couteau ou un vide-pomme et un plat allant au four.',
      'Choisissez deux pommes de taille proche. Vérifiez qu’elles sont tendres et laissez-les tiédir avant de les servir.'),
    'Salade de pommes et poires': fiche(
      ['1 pomme', '1 poire'], '10 min', 'Sans cuisson',
      'Un couteau, une planche et un bol.',
      'Épluchez les fruits si leur peau est difficile à manger et coupez-les juste avant le service.'),
    'Poire à la cannelle': fiche(
      ['2 poires', '2 cuillères à soupe d’eau', '1 pincée de cannelle'], '10 min', '10 à 15 min',
      'Un épluche-légumes, un couteau et une casserole avec couvercle.',
      'La durée dépend de la maturité des poires : arrêtez la cuisson lorsqu’une fourchette traverse facilement les morceaux.'),
    'Fromage blanc à la banane': fiche(
      ['2 portions de fromage blanc, soit environ 200 g', '1 banane'], '5 min', 'Sans cuisson',
      'Une assiette, une fourchette et deux bols.',
      'Une banane mûre s’écrase facilement. Ajoutez-la au dernier moment et servez le fromage blanc bien frais.'),
    'Compote de pommes': fiche(
      ['2 pommes', '2 cuillères à soupe d’eau'], '10 min', '15 à 20 min',
      'Un épluche-légumes, un couteau, une casserole avec couvercle et une fourchette.',
      'Surveillez la casserole et ajoutez un peu d’eau si les pommes attachent. Mixez si une texture lisse est souhaitée.'),
    'Yaourt à la poire': fiche(
      ['2 yaourts nature', '1 poire'], '5 à 10 min', 'Sans cuisson',
      'Un épluche-légumes, un couteau et deux bols.',
      'Choisissez une poire mûre et retirez le cœur. Coupez la chair en petits morceaux juste avant le service.'),
    'Compote de poires': fiche(
      ['3 poires', '2 cuillères à soupe d’eau'], '10 min', '15 à 20 min',
      'Un épluche-légumes, un couteau, une casserole avec couvercle et une fourchette.',
      'Les poires très mûres cuisent plus vite. Écrasez-les lorsque les morceaux sont tendres.'),
    'Pommes à la cannelle': fiche(
      ['2 pommes', '2 cuillères à soupe d’eau', '1 pincée de cannelle'], '10 min', '15 à 20 min',
      'Un épluche-légumes, un couteau et une casserole avec couvercle.',
      'Remuez pendant la cuisson et ajoutez la cannelle à la fin pour mieux doser son parfum.'),
    'Fromage blanc aux fraises': fiche(
      ['200 g de fromage blanc', '150 g de fraises'], '10 min', 'Sans cuisson',
      'Une passoire, un couteau et deux bols.',
      'Lavez les fraises avant de retirer les queues pour éviter qu’elles ne se gorgent d’eau.'),
    'Salade de banane et orange': fiche(
      ['1 banane', '1 orange'], '10 min', 'Sans cuisson',
      'Un couteau, une planche et un bol.',
      'Retirez les pépins et les parties dures de l’orange. Mélangez délicatement pour ne pas écraser la banane.'),
    'Poires au four': fiche(
      ['2 poires', '2 cuillères à soupe d’eau'], '10 min', '25 à 35 min',
      'Un couteau, une cuillère et un plat allant au four.',
      'Retirez les cœurs à la cuillère et vérifiez la tendreté avec une fourchette ; laissez tiédir avant de servir.'),
    'Yaourt à la banane': fiche(
      ['2 yaourts nature', '1 banane'], '5 min', 'Sans cuisson',
      'Un couteau et deux bols.',
      'Coupez la banane juste avant de servir. Pour une texture plus lisse, écrasez-la à la fourchette.'),
    'Compote pomme-banane': fiche(
      ['2 pommes', '1 banane', '2 cuillères à soupe d’eau'], '10 min', '15 à 20 min',
      'Un épluche-légumes, un couteau, une casserole avec couvercle et une fourchette.',
      'Ajoutez la banane après la cuisson des pommes, puis écrasez le tout à la texture souhaitée.'),
    'Fraises au yaourt': fiche(
      ['150 g de fraises', '2 yaourts nature'], '10 min', 'Sans cuisson',
      'Une passoire, un couteau et deux bols.',
      'Lavez les fraises avant de les équeuter. Mélangez-les aux yaourts juste avant de servir.'),
    'Semoule au lait': fiche(
      ['40 g de semoule fine', '400 ml de lait', '1 cuillère à café de sucre'], '5 min', 'Selon le paquet de semoule',
      'Une casserole, un fouet ou une cuillère en bois et deux bols.',
      'Versez la semoule en pluie dans le lait frémissant et remuez constamment ; elle épaissit encore en refroidissant.'),
    'Pomme et poire au four': fiche(
      ['1 pomme', '1 poire', '2 cuillères à soupe d’eau'], '10 min', '25 à 35 min',
      'Un couteau, une planche et un plat allant au four.',
      'Coupez les fruits en morceaux de taille proche. S’ils ne sont pas tendres après 25 minutes, poursuivez un peu la cuisson.')
  };

  const epices = {
    'Omelette aux courgettes': ['1 petite pincée de paprika doux (facultatif)', 'À la fin de la cuisson, saupoudrez de paprika doux si vous le souhaitez.'],
    'Soupe de carottes et pommes de terre': ['1 petite pincée de cumin moulu (facultatif)', 'Après avoir mixé la soupe, ajoutez le cumin si vous le souhaitez et mélangez.'],
    'Pâtes aux tomates et au basilic': ['1 petite pincée de paprika doux (facultatif)', 'Avant de servir, ajoutez le paprika doux si vous le souhaitez et mélangez.'],
    'Compote pomme-poire': ['1 petite pincée de cannelle moulue (facultatif)', 'Après cuisson, ajoutez la cannelle si vous le souhaitez et mélangez.'],
    'Riz aux petits pois et carottes': ['1 petite pincée de curcuma moulu (facultatif)', 'Avant de servir, ajoutez le curcuma si vous le souhaitez et mélangez bien.'],
    'Pommes de terre au fromage blanc': ['1 petite pincée de paprika doux (facultatif)', 'Si vous le souhaitez, mélangez le paprika doux au fromage blanc avant de servir.'],
    'Poêlée de haricots blancs à la tomate': ['1 petite pincée de cumin moulu (facultatif)', 'En fin de cuisson, ajoutez le cumin si vous le souhaitez et mélangez.'],
    'Salade de lentilles et tomates': ['1 petite pincée de cumin moulu (facultatif)', 'Avant de servir, ajoutez le cumin si vous le souhaitez et mélangez.'],
    'Velouté de courgettes': ['1 petite pincée de noix de muscade moulue (facultatif)', 'Après avoir mixé le velouté, ajoutez la muscade si vous le souhaitez et mélangez.'],
    'Semoule aux légumes': ['1 petite pincée de cumin moulu (facultatif)', 'Avant de servir, ajoutez le cumin si vous le souhaitez et mélangez.'],
    'Poêlée de champignons': ['1 petite pincée de paprika doux (facultatif)', 'En fin de cuisson, ajoutez le paprika doux si vous le souhaitez et mélangez.'],
    'Salade de riz aux petits pois': ['1 petite pincée de curcuma moulu (facultatif)', 'Avant de servir, ajoutez le curcuma si vous le souhaitez et mélangez bien.'],
    'Omelette aux épinards': ['1 petite pincée de noix de muscade moulue (facultatif)', 'À la fin de la cuisson, ajoutez la muscade si vous le souhaitez.'],
    'Soupe de poireaux et pommes de terre': ['1 petite pincée de noix de muscade moulue (facultatif)', 'Après avoir mixé la soupe, ajoutez la muscade si vous le souhaitez et mélangez.'],
    'Salade de pois chiches au concombre': ['1 petite pincée de cumin moulu (facultatif)', 'Avant de servir, ajoutez le cumin si vous le souhaitez et mélangez.'],
    'Riz aux courgettes': ['1 petite pincée de curcuma moulu (facultatif)', 'Avant de servir, ajoutez le curcuma si vous le souhaitez et mélangez bien.'],
    'Pâtes aux champignons': ['1 petite pincée de noix de muscade moulue (facultatif)', 'Avant de servir, ajoutez la muscade si vous le souhaitez et mélangez à la sauce.'],
    'Lentilles aux carottes': ['1 petite pincée de cumin moulu (facultatif)', 'En fin de cuisson, ajoutez le cumin si vous le souhaitez et mélangez.'],
    'Purée de patate douce': ['1 petite pincée de cannelle moulue (facultatif)', 'Après avoir écrasé la patate douce, ajoutez la cannelle si vous le souhaitez et mélangez.'],
    'Chou-fleur au fromage': ['1 petite pincée de noix de muscade moulue (facultatif)', 'À la sortie du four, ajoutez la muscade si vous le souhaitez avant de servir.'],
    'Pommes de terre aux haricots verts': ['1 petite pincée de paprika doux (facultatif)', 'Avant de servir, ajoutez le paprika doux si vous le souhaitez et mélangez.'],
    'Semoule aux pois chiches': ['1 petite pincée de cumin moulu (facultatif)', 'Avant de servir, ajoutez le cumin si vous le souhaitez et mélangez.'],
    'Salade de betterave et pomme': ['1 petite pincée de cumin moulu (facultatif)', 'Avant de servir, mélangez le cumin au yaourt si vous le souhaitez.'],
    'Velouté de potiron': ['1 petite pincée de noix de muscade moulue (facultatif)', 'Après avoir mixé le velouté, ajoutez la muscade si vous le souhaitez et mélangez.'],
    'Pâtes au brocoli': ['1 petite pincée de paprika doux (facultatif)', 'Avant de servir, ajoutez le paprika doux si vous le souhaitez et mélangez.'],
    'Gratin de courgettes': ['1 petite pincée de noix de muscade moulue (facultatif)', 'À la sortie du four, ajoutez la muscade si vous le souhaitez avant de servir.'],
    'Riz aux tomates': ['1 petite pincée de paprika doux (facultatif)', 'Avant de servir, ajoutez le paprika doux si vous le souhaitez et mélangez.'],
    'Salade de pâtes aux carottes': ['1 petite pincée de cumin moulu (facultatif)', 'Avant de servir, ajoutez le cumin si vous le souhaitez et mélangez.'],
    'Haricots rouges au maïs': ['1 petite pincée de paprika doux (facultatif)', 'En fin de cuisson, ajoutez le paprika doux si vous le souhaitez et mélangez.'],
    'Poireaux fondants à la crème': ['1 petite pincée de noix de muscade moulue (facultatif)', 'Après avoir ajouté la crème, ajoutez la muscade si vous le souhaitez et mélangez.'],
    'Polenta aux tomates': ['1 petite pincée de paprika doux (facultatif)', 'Avant de servir, ajoutez le paprika doux si vous le souhaitez sur les tomates.'],
    'Purée de carottes et pommes de terre': ['1 petite pincée de cumin moulu (facultatif)', 'Après avoir écrasé les légumes, ajoutez le cumin si vous le souhaitez et mélangez.'],
    'Yaourt aux fruits': ['1 petite pincée de vanille en poudre (facultatif)', 'Avant de servir, ajoutez la vanille si vous le souhaitez sur les fruits.'],
    'Bananes à la cannelle': null,
    'Pomme au four': ['1 petite pincée de cannelle moulue (facultatif)', 'À la sortie du four, ajoutez la cannelle si vous le souhaitez avant de servir.'],
    'Salade de pommes et poires': ['1 petite pincée de cannelle moulue (facultatif)', 'Avant de servir, ajoutez la cannelle si vous le souhaitez et mélangez.'],
    'Poire à la cannelle': null,
    'Fromage blanc à la banane': ['1 petite pincée de vanille en poudre (facultatif)', 'Avant de servir, ajoutez la vanille si vous le souhaitez et mélangez.'],
    'Compote de pommes': ['1 petite pincée de cannelle moulue (facultatif)', 'Après cuisson, ajoutez la cannelle si vous le souhaitez et mélangez.'],
    'Yaourt à la poire': ['1 petite pincée de vanille en poudre (facultatif)', 'Avant de servir, ajoutez la vanille si vous le souhaitez.'],
    'Compote de poires': ['1 petite pincée de vanille en poudre (facultatif)', 'Après cuisson, ajoutez la vanille si vous le souhaitez et mélangez.'],
    'Pommes à la cannelle': null,
    'Fromage blanc aux fraises': ['1 petite pincée de vanille en poudre (facultatif)', 'Avant de servir, ajoutez la vanille si vous le souhaitez et mélangez.'],
    'Salade de banane et orange': ['1 petite pincée de cannelle moulue (facultatif)', 'Avant de servir, ajoutez la cannelle si vous le souhaitez et mélangez.'],
    'Poires au four': ['1 petite pincée de cannelle moulue (facultatif)', 'À la sortie du four, ajoutez la cannelle si vous le souhaitez avant de servir.'],
    'Yaourt à la banane': ['1 petite pincée de vanille en poudre (facultatif)', 'Avant de servir, ajoutez la vanille si vous le souhaitez.'],
    'Compote pomme-banane': ['1 petite pincée de cannelle moulue (facultatif)', 'Après cuisson, ajoutez la cannelle si vous le souhaitez et mélangez.'],
    'Fraises au yaourt': ['1 petite pincée de vanille en poudre (facultatif)', 'Avant de servir, ajoutez la vanille si vous le souhaitez et mélangez.'],
    'Semoule au lait': ['1 petite pincée de vanille en poudre (facultatif)', 'Après cuisson, ajoutez la vanille si vous le souhaitez et mélangez.'],
    'Pomme et poire au four': ['1 petite pincée de cannelle moulue (facultatif)', 'À la sortie du four, ajoutez la cannelle si vous le souhaitez avant de servir.']
  };

  const desserts = new Set(catalog.desserts.map(item => item[0]));
  for (const [title, epice] of Object.entries(epices)) {
    if (!recipes[title]) throw new Error(`Recette introuvable pour l’épice : ${title}`);
    recipes[title].epice = epice;
    if (epice) recipes[title].ingredients.push(epice[0]);
    recipes[title].selPoivre = !desserts.has(title);
    if (recipes[title].selPoivre) {
      recipes[title].ingredients.push('1 petite pincée de sel et 1 de poivre (facultatifs, selon vos besoins)');
    }
  }
  for (const title of Object.keys(recipes)) {
    if (!Object.prototype.hasOwnProperty.call(epices, title)) throw new Error(`Épice manquante pour la recette : ${title}`);
  }

  function separateSteps(steps) {
    return steps.flatMap(step => step.replace(/([.!?])\s+(?=[A-ZÀ-ÖØ-Þ])/g, '$1\n').split('\n'));
  }

  function seasoning(item) {
    const recipe = recipes[item[0]];
    if (!recipe) throw new Error(`Fiche de recette incomplète : ${item[0]}`);
    return [
      ...(recipe.epice ? [recipe.epice[1]] : []),
      ...(recipe.selPoivre ? ['Avant de servir, salez et poivrez légèrement si vous le souhaitez, en tenant compte de vos éventuelles recommandations de santé.'] : [])
    ];
  }

  function format(item, steps) {
    const recipe = recipes[item[0]];
    if (!recipe || !Array.isArray(steps)) throw new Error(`Fiche de recette incomplète : ${item[0]}`);
    return [
      'Pour 2 personnes',
      `Préparation : ${recipe.preparation} · Cuisson : ${recipe.cuisson}`,
      `Ustensiles : ${recipe.ustensiles}`,
      `Ingrédients :\n${recipe.ingredients.map(ingredient => `- ${ingredient}`).join('\n')}`,
      `Étapes :\n${separateSteps(steps).map((step, index) => `${index + 1}. ${step}`).join('\n')}`,
      ...(seasoning(item).length ? [`Assaisonnement, avant de servir :\n${seasoning(item).join('\n')}`] : []),
      `Conseil : ${recipe.conseil}`
    ].join('\n\n');
  }

  return { recipes, format, separateSteps, seasoning };
});
