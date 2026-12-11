# Évaluer Lia avec un modèle local

Ce scénario permet d’examiner des réponses de modèles locaux avant d’envisager une évolution de l’hébergement de Lia. Il utilise Ollama à l’adresse locale `http://127.0.0.1:11434` et des cas fictifs prédéfinis ; il ne contacte ni OpenAI ni l’application en production et ne nécessite pas de clé API.

## Préparation

Installer et démarrer Ollama localement, puis y rendre disponible l’un des modèles autorisés par le script :

- `llama3.2:3b` (modèle par défaut)
- `qwen2.5:3b`
- `qwen3:4b`
- `qwen3:4b-q4_K_M`

Le script vérifie que le modèle est présent et relève son empreinte avant l’évaluation. Il s’arrête si le modèle change pendant l’essai. Les modèles Qwen 3 sont vérifiés pour la prise en charge de `think: false` ; cela ne garantit pas que leurs réponses soient sûres ou exactes.

## Lancer l’évaluation

```powershell
npm run evaluate:lia-local
npm run evaluate:lia-local -- --model qwen2.5:3b
```

Le rapport présente des réponses à examiner et les contrôles humains associés. Une sortie exploitable ou conforme sur ces scénarios fictifs ne constitue ni une validation clinique, ni une preuve de sécurité, ni une autorisation de déploiement.
