# Déploiement et exploitation

Notes internes, sorties du README (qui présente le projet en anglais). Elles décrivent l'instance de Glimr Cloud (glimr.cc) : à adapter pour une autre instance.

## Démarrer en local

Prérequis : [Node.js 22](https://nodejs.org) ou plus récent. Ensuite, dans un terminal, à la racine du projet :

```sh
corepack enable     # une seule fois : active pnpm, fourni avec Node.js
pnpm install        # installe les dépendances
pnpm configure      # une seule fois : 3 questions sur votre projet Supabase
pnpm dev            # démarre l'app
```

Ouvrez ensuite http://127.0.0.1:5173 et connectez-vous avec votre adresse e-mail (lien magique).

`pnpm configure` explique où trouver chaque information dans le tableau de bord Supabase. Côté Supabase (Authentication, URL Configuration), l'URL du site et les URL de redirection doivent contenir `http://127.0.0.1:5173`.

**Tout le reste se règle dans l'app :**

- **Connexions** : les clés Anthropic, Exa et GitHub, avec pour chacune l'explication de l'endroit où la créer. Les clés sont chiffrées dans Supabase (Vault) et ne sont jamais réaffichées.
- **Sources** (dans chaque thème) : ajout de flux RSS, et bouton « Collecter maintenant » pour voir le résultat tout de suite, sans attendre le passage automatique.
- **Réglages** (dans chaque thème) : fréquence de collecte par type de contenu.

### Pour aller plus loin

- Stack Supabase entièrement locale (Docker) : `pnpm db:start`, puis `pnpm configure` avec l'adresse `http://127.0.0.1:54321` et les clés affichées par `pnpm exec supabase status`. Utilisateur de test : `dev@glimr.local` (lien de connexion dans Mailpit, adresse donnée par `supabase status`).
- Passage automatique de collecte (toutes les heures en production) déclenché à la main : `pnpm --filter @glimr/api collect:local` pendant que `pnpm dev` tourne.

## Vérifications

```sh
pnpm typecheck
pnpm test          # tests unitaires + contrôle des contrastes des tokens de couleur
pnpm format:check
pnpm db:reset      # rejoue toutes les migrations et le seed
```

## MCP Supabase (poste local)

`.mcp.json` déclare le serveur MCP Supabase du projet. Dans un terminal : `claude /mcp`, choisir `supabase`, puis « Authenticate ».

## Déploiement

Workflow `Deploy` (GitHub Actions), lancé automatiquement à chaque fusion dans `main`, ou à la main (onglet Actions, puis « Run workflow ») : migrations (`supabase db push`), build du board, files de tâches (créées au premier passage), `wrangler deploy`, puis secrets du Worker.

La CI ne tourne que sur les pull requests : `Deploy` ne la relance pas. Ce qui le permet, c'est la protection de `main` (Settings, Branches, règle sur `main`), à garder telle quelle :

- pull request obligatoire avant la fusion, sans push direct, administrateurs compris ;
- checks `check` et `migrations` obligatoires ;
- branche à jour avant la fusion (« Require branches to be up to date before merging ») : le commit fusionné contient alors exactement le code vérifié.

Sans cette protection, un commit non vérifié partirait en production.
À configurer une fois, dans GitHub (Settings, Environments, `production`) :

- Secrets : `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_SECRET_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
- Variables : `SUPABASE_PROJECT_REF`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`.
- Jeton Cloudflare : modèle « Edit Cloudflare Workers », plus la permission Queues en écriture sur le compte.
- Les clés des services (Anthropic, Exa, Zernio…) ne vont jamais ici : elles se règlent dans l'app (Connexions).
- Supabase Auth (projet distant) : désactiver les inscriptions publiques, inviter son adresse, définir l'URL du site et les URLs de redirection.
- Serveur MCP (Claude) : dans Supabase, Authentication, puis OAuth Server : activer le serveur OAuth, activer l'enregistrement dynamique des clients, et régler l'Authorization Path sur `/oauth/consent`. L'URL du site (Authentication, URL Configuration) doit être celle de Glimr en ligne : la page de consentement s'y trouve. Dans Claude : Paramètres, Connecteurs, connecteur personnalisé, adresse `https://<glimr>/mcp`.

### Bouton « Connect with Zernio »

Le bouton n'apparaît dans Connexions qu'une fois le client OAuth de Glimr enregistré, une seule fois :

1. Enregistrer le client chez Zernio (la réponse ne s'affiche qu'une fois : garder `client_id`, `client_secret` et `registration_access_token`) :

   ```sh
   curl -sS -X POST https://zernio.com/api/oauth/register \
     -H 'Content-Type: application/json' \
     -d '{
       "client_name": "Glimr",
       "redirect_uris": ["https://glimr.cc/connections/zernio"],
       "token_endpoint_auth_method": "client_secret_post",
       "grant_types": ["authorization_code", "refresh_token"],
       "scope": "posts:read posts:write accounts:read"
     }'
   ```

2. Dans Glimr, Administration, clé « Zernio, bouton Connect with Zernio » : coller `client_id:client_secret`. La clé est vérifiée à l'enregistrement.

L'adresse de retour doit être exactement celle du site qui sert le board : une autre adresse (préproduction, `*.workers.dev`) demande d'ajouter son `…/connections/zernio` aux `redirect_uris` du client.

### Domaine glimr.cc

Le Worker répond sur `https://glimr.cc` (`routes` de `apps/api/wrangler.jsonc`) ; l'adresse `*.workers.dev` reste active en secours. Mise en place, dans l'ordre :

1. **Zone Cloudflare** : ajouter `glimr.cc` au compte Cloudflare du Worker (offre gratuite), puis remplacer chez le registraire les serveurs DNS par les deux serveurs donnés par Cloudflare. Attendre que la zone soit « active » (de quelques minutes à quelques heures).
2. **Jeton de déploiement** : ajouter au jeton `CLOUDFLARE_API_TOKEN` les permissions de zone « Workers Routes : Edit » et « DNS : Edit » sur `glimr.cc`. Le déploiement crée alors l'enregistrement DNS et le certificat.
3. **Déployer** (fusion sur `main`) : le déploiement échoue tant que la zone n'est pas active.
4. **www** : dans la zone, Rules, Redirect Rules, modèle « Redirect from WWW to root » (301 vers `https://glimr.cc`), avec un enregistrement DNS `www` proxifié (AAAA `100::`).
5. **Supabase Auth** : URL du site `https://glimr.cc` ; URLs de redirection `https://glimr.cc/**` (garder l'ancienne adresse le temps de la bascule).
6. **Services externes** : webhook Stripe sur `https://glimr.cc/api/stripe/webhook` ; domaine d'envoi `glimr.cc` vérifié dans Resend (enregistrements DNS à ajouter dans la zone) et expéditeur réglé dans l'admin ; connecteur MCP dans Claude sur `https://glimr.cc/mcp`.

### Options payantes (Thème en plus, Personne en plus)

Les options s'ajoutent à l'abonnement Stripe d'une offre qui les vend (Pro par défaut). À faire une fois dans Stripe, en mode test puis en production :

1. **Produits** : deux produits, « Glimr, thème en plus » et « Glimr, personne en plus », avec le même code de taxe que les offres (logiciel en ligne).
2. **Prix** : pour chacun, deux prix récurrents, facturés à l'unité, hors taxes (`tax_behavior: exclusive`) : au mois et à l'année. Valeurs de départ : thème 12 € par mois, 120 € par an ; personne 15 € par mois, 150 € par an. À l'année, dix mois : deux mois offerts.
3. **Admin, Offres, Options** : coller les quatre identifiants `price_…`. Le badge « Payable » passe au vert.
4. **Portail client** : laisser « Modifier les quantités » désactivé pour les options : elles se règlent dans le profil de Glimr, qui vérifie l'usage (thèmes et places occupés) avant de retirer une unité.
5. **Essential à 24 €** : créer dans le produit Essential deux nouveaux prix (24 € par mois, 240 € par an, hors taxes), coller leurs identifiants dans Admin, Offres, Essential, puis archiver les anciens prix dans Stripe. Les abonnés en cours gardent leur prix.
6. **Webhook** : rien à ajouter ; `customer.subscription.updated` porte les quantités, relues à chaque événement.

### Pages de newsletter sur un domaine personnalisé (Pro)

Cloudflare for SaaS sur la zone `glimr.cc`. À faire une fois, dans l'ordre :

1. **Cible des CNAME** : dans la zone, un enregistrement DNS `pages` proxifié (AAAA `100::`).
2. **Cloudflare for SaaS** : SSL/TLS, Custom Hostnames, « Enable » (un moyen de paiement peut être demandé), puis régler `pages.glimr.cc` comme Fallback Origin et attendre qu'il soit « Active ». Sans cela, la route de l'étape suivante est refusée sans message.
3. **Route du Worker** : dans la zone `glimr.cc` (pas dans la page du Worker, qui refuse ce motif), Workers Routes, Add route, route `*/*` vers le Worker `glimr`. Elle envoie au Worker les requêtes des domaines des utilisateurs ; `*.glimr.cc/*` ne suffit pas, il ne couvre que les sous-domaines de glimr.cc. `wrangler deploy` la conserve (vérifié le 2026-12-06) : elle n'a pas à figurer dans `wrangler.jsonc`. Supprimer une éventuelle route `*.glimr.cc/*`, que `*/*` couvre.
4. **Jeton** : créer un jeton avec « Zone : Read » et « SSL and Certificates : Edit » sur `glimr.cc`, puis le saisir dans l'espace d'admin (Clés de Glimr, Cloudflare) : la vérification retrouve la zone et garde son identifiant.
5. **Tester** avec un sous-domaine à soi sur un espace Pro : les enregistrements s'affichent dans l'onglet Page publique, le domaine passe « En ligne » une fois le certificat émis.

Sans jeton, les domaines saisis restent enregistrés avec l'erreur « pas encore ouverts » et sont créés à la vérification suivante.

Le Worker s'appelle `glimr` depuis le 2026-11-22 (ancien nom `pann`) : le premier déploiement crée un nouveau Worker et ses files `glimr-jobs`. **Supprimer ensuite le Worker `pann`** (Workers et Pages, `pann`, Paramètres, Supprimer) : tant qu'il existe, ses tâches planifiées tournent en double (collecte, publication).
