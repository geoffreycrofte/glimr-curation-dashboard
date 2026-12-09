# Idées et choses à faire

Liste vivante : une ligne passe dans `DECISIONS.md` (et sort d'ici) quand elle est faite.

## Prochaine mission : découverte, onboarding et création de posts

Décidée le 2026-11-16, arbitrée le 2026-11-17 : **tout d'un coup**, sans version allégée ni redirections. Détail et réponses de Geoffrey : `docs/studies/onboarding-ia.md`.

1. **Valider (S)** : tests de premier lancement en pensée à voix haute, dont une personne avec lecteur d'écran ; test d'arborescence ; essai de Buffer, Hootsuite et Publer.
2. **Fondations** :
   - **Espace d'admin** (compte de Geoffrey seulement) : clés de Glimr (IA, Zernio en mode plateforme, Resend) et centre de coûts du crédit Glimr. _Fait._
   - **Toutes les langues pour les contenus** : un thème publie dans n'importe quelle langue, l'interface reste en français et en anglais. _Fait._
   - **Demande d'accès motivée**, envoyée par e-mail à Geoffrey avec Resend (l'inscription reste sur invitation). _Fait._
3. **Onboarding** : objectif, réseaux (avec « autre réseau », demandes traitées et priorisées), conversation de cadrage payée par le crédit Glimr, relecture avant enregistrement, Aperçu avec liste de démarrage, première collecte immédiate. _Fait_, y compris « Ajuster avec l'assistant » et le souhait de newsletter.
4. **Nouvelle architecture** : Aujourd'hui (tous thèmes), puis par thème Aperçu, Veille, Conversations, Création, Calendrier (créneaux distincts par outil), Réglages regroupés par sujet. La métaphore de l'orpaillage sort du board. _Fait._
5. **Création, première version (L)** : les 5 réseaux actuels, recherche avant rédaction, posts ancrés dans leurs sources, images dans l'offre intermédiaire. _Fait_ (trois modes : mes idées, liens, recherche ; vos propres images avec texte alternatif obligatoire ; images générées par IA depuis le 2026-11-29).
6. **Différenciateurs (M)** : voix de l'auteur en réglages, séries de posts, idées tirées de la veille et des conversations, contrôle d'accessibilité des posts. _Fait._
7. **Ensuite** : élargir les réseaux de Création.

- **À vérifier en production** :
  - **Pages de newsletter** (2026-12-05) : le routage du Worker (board, liens profonds, `/assets`), une première inscription Brevo (modèle de double confirmation, redirection après confirmation) et SendFox (format `lists[]`). Cloudflare for SaaS est configuré (route `*/*`, jeton dans l'espace d'admin) : reste un premier domaine Pro de bout en bout.
  - **Un texte par longueur et raccourcissement** (2026-12-09) : à la validation d'un article, Bluesky et W reçoivent le même texte, sous 300 caractères lien compris ; le coût `shorten` reste faible dans le budget.
  - **Conversations** (2026-12-07) : compte rendu de recherche, comptes exclus, comptes Bluesky connectés ignorés.
- **Posts LinkedIn publiés avec des `**`** (essai du gras, 2026-12-08) : quatre posts, à corriger à la main sur LinkedIn.

## Idées

- **Offres et page de tarifs** (modèle du 2026-11-17, remplace celui du 2026-11-12 ; résumé aussi dans `docs/CONTEXT.md`, section 12) :
  1. **Offre « clés personnelles »**, environ 2 € par mois avec engagement d'un an : l'utilisateur apporte ses propres clés (IA, Zernio, Exa…) et règle ses budgets en dollars, comme aujourd'hui.
  2. **Offre intermédiaire**, au mois ou à l'année : Glimr fournit l'IA et les services. On parle de budget en **tokens**, jamais en dollars, pour effacer la comparaison avec le coût d'achat. Nombre de réseaux limité.
  3. **Offre supérieure** : le même service, plus cher, avec des quotas plus élevés.
  4. **Enterprise** : sur mesure, négociée directement avec Geoffrey.
  - **Analyse de la concurrence faite** (2026-11-21) : `docs/studies/tarifs-concurrence.md`. Reste à fixer les prix et les quotas ; thèmes par offre proposés par Geoffrey : 2, 3 et 5, sur mesure au-delà. Page de tarifs : comparaison « sans Glimr / avec Glimr » à la façon d'Odoo, concurrents nommés en exemple, « tarifs relevés en 2026 » en petit.
  - **Fait (2026-11-21 et 22)** : offre par espace et limites (admin), tokens pondérés, IA et recherche fournies par Glimr avec quota, limite de thèmes, prix, essai de 14 jours, paiement Stripe (Checkout, portail, webhook), page de tarifs. Stripe en production depuis le 2026-11-30 (clé restreinte live, secret du webhook, prix live). **Reste** : un premier paiement réel (offre « clés personnelles » depuis un espace de test, puis remboursement) pour vérifier toute la chaîne : droits de la clé restreinte (Checkout, portail, abonnements, clients), évènements envoyés au webhook, offre appliquée.
  - **Liens affiliés** (idée de Geoffrey, 2026-11-21) : surtout pour l'offre « clés personnelles », où la personne ouvre ses propres comptes. Conseiller les services que Glimr sait utiliser (Zernio, Brevo, SendFox, et Mailchimp ou d'autres services d'envoi s'ils sont ajoutés) avec un lien affilié, sur la page Connexions et dans l'onboarding : une offre peu chère, et un revenu en recommandant ces services. À vérifier pour chacun : existence d'un programme, commission, conditions (mention obligatoire du lien affilié). Mailchimp n'est pas encore pris en charge par Glimr.
- **Dev.to en destination** (idée de Geoffrey, 2026-12-09) : publication par clé API personnelle (réglée par espace, page Connexions, comme les autres clés). Deux usages :
  1. publier la newsletter du thème sur Dev.to, comme article ;
  2. publier comme les autres réseaux, et surtout un **récapitulatif de la veille** en un seul article, pour ceux qui partagent leur veille sous forme de post unique. Ajouter ses valeurs par défaut dans `NETWORK_POST_DEFAULTS`.
- **WordPress en destination** (même idée) : pour ceux qui tiennent un blog. Faire sa veille en semaine, la partager chaque jour sur les réseaux, puis publier un récapitulatif sur le blog en fin de semaine (par exemple). Recoupe la newsletter : le récapitulatif pourrait en reprendre la sélection et la mise en forme.

## Déjà évoqué

- **Zernio en mode plateforme** pour un produit SaaS : une clé Glimr, un profil Zernio par espace, boutons « Connecter » dans les réglages, facturation au compte connecté (voir zernio.com/use-cases/saas-platforms).
- **Fiche source partagée** : les résumés d'une source réutilisés d'un thème à l'autre.
