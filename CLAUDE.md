# Bot Discord Brothers Life — notes de reprise

Bot Discord multi-serveurs pour la communauté RP **Brothers Life** (serveur FiveM Qbox) : il gère plusieurs serveurs Discord comme un seul réseau et s'administre depuis un panel web React en français. Tout le texte visible (Discord, panel, commits) est en **français** ; le code et ses commentaires en anglais.

État au 2026-10-14 : **v1.11.0 publiée** ; sur la branche `claude/determined-wozniak-qisgw1` (pas encore publiée, future **v2.0.0**) : passage à **PostgreSQL** (tout le code asynchrone), **séparation bot / API / front** (`docs/architecture.md`), fusion en cours avec l'ancien panel FiveM (dépôts `bl-panel-api` / `bl-panel-front` : télémétrie du jeu) pour un hébergement sur **webgune**. 499 tests.

## Commandes

```bash
npm run db:test        # PostgreSQL de test dans Docker (postgres/root, port 5432) : nécessaire pour npm test
npm run dev            # tout-en-un (bot + panel API) avec nodemon (lit .env)
npm run dev:bot / dev:api / dev:front   # les morceaux séparés
npm run dev:web        # panel Vite seul (web/)
npm test               # node --test "test/**/*.test.js" (TEST_DATABASE_URL, défaut postgres://postgres:root@127.0.0.1:5432/postgres)
npm run lint           # eslint src/ test/ launcher.js launcher/
npm run build:web      # npm ci + tsc -b + vite build du panel (web/dist servi par le bot)
cd web && npx tsc -b && npx eslint src   # vérif du panel
npm run deploy:dev     # enregistre les commandes slash sur le serveur de dev
npm run egg            # régénère l'egg Pterodactyl
npm run bruno          # régénère la collection Bruno de l'API (bruno/)
```

Avant tout commit : `npm run lint`, `npm test`, et pour le panel `npx tsc -b` + `npx vite build` dans `web/`. La CI (`.github/workflows/ci.yml`) refait lint + tests + build du panel.

## Architecture

- **Node ESM**, discord.js 14, **PostgreSQL** via `pg` (`src/db/index.js` : `db.prepare(sql).get/all/run()` **asynchrones**, `await db.transaction(async () => …)()`, paramètres `?` ou `@nom` compilés en `$n`, `run()` → `{ changes, lastInsertRowid }` grâce à un `RETURNING id` ajouté, BIGINT/NUMERIC → nombres), migrations `src/db/migrations/NNN_*.sql` (`001_init.sql` = tout le schéma de la v1.11.0 + `files`), **Fastify** pour l'API du panel. mysql2 ne sert plus qu'à lire la base du jeu FiveM.
- **Processus** : `src/index.js` tout-en-un ; déploiement séparé `src/bot.js` (Discord, tâches, services à état, liaison interne `src/bot/link.js`), `src/api.js` (API, exécuteur et services distants `src/api/link.js`, sans token), `src/front.js` (panel + relais `/api`, `src/web/front.js`). Liaison : le **bot ouvre un websocket vers l'API** (`API_URL` + `/internal/bot`, `INTERNAL_TOKEN`, `src/rpc/socket.js` + `src/rpc/peer.js`), appels et événements passent dans les deux sens ; le bot n'ouvre aucun port (webgune). Services relayés au bot : `BOT_SERVICES` dans `context.js`. Démarrage commun : `src/app/process.js`, tâches `src/app/tasks.js`.
- **Cache partagé** (`src/core/cache.js`, `core.cache.wrap(clé, { ttl, stale }, build)`) : Redis si `REDIS_URL` (webgune : `brl-redis`, sur `brl-panel` seulement), mémoire du processus sinon ou en cas de panne ; valeurs JSON. Sert aux rapports FiveM.
- **Fichiers partagés** (images envoyées, transcripts, archives) : table `files` (`core.files`, `core.uploads` asynchrone), jamais sur le disque d'un processus.
- **Panel** (`web/`) : React 19, Vite, TanStack Router (routes fichiers dans `web/src/routes/_authenticated/`, `routeTree.gen.ts` généré par Vite) + TanStack Query, shadcn/ui, Tailwind v4, recharts. Composants maison dans `web/src/components/app/ui.tsx` (`Page`, `Section`, `StatCards`, `Pill`, `EmptyState`, `Notice`, `UserAvatar`…) et `pickers.tsx`.
- `src/core/` : toute la logique, **sans discord.js**. Chaque service est créé dans `src/core/context.js` (`createCore`) et reçoit `executor` (accès Discord), `audit`, `settings`, `logs`, `network`, `ranks`… **Aucune requête à la création d'un service** : ce qui doit être chargé au démarrage va dans `init()` (caches) ou `recover()` (réparations du seul processus bot), appelés par `core.init({ worker })`.
- `src/bot/executor.js` : la seule couche qui parle à Discord (envoyer, rôles, membres, vocal, messages de log…). Dans l'API, c'est un proxy vers le bot : arguments et retours sérialisables (Buffer ok, pas de fonctions ni de chemins de fichiers locaux). Dans les tests, `test/helpers.js` fournit un **faux exécuteur** (`await createTestCore()`, `await withNetwork()`).
- `src/bot/commands/<catégorie>/*.js` : commandes slash (`data` + `execute` + `autocomplete`). **Toute commande doit être listée dans `src/core/commandCatalog.js`** (un test le vérifie).
- `src/bot/components/*.js` : boutons/menus/modales, routés par le **préfixe du customId** (`export const prefix = 'mu'` → `mu:action:…`).
- `src/bot/events/*.js` : événements Discord. `src/bot/eventLog.js` transforme les événements en logs.
- `src/web/routes/*.js` : routes API, chacune avec `config: { permission: 'x.y' }`. Enregistrées dans `src/web/server.js`.
- Tâches périodiques : `setInterval` dans `src/index.js` (ticks des services).

## Conventions à respecter

- **Asynchrone partout** : toute méthode de service qui touche la base est `async` ; **toujours `await`** un appel de service (un oubli renvoie une Promise, toujours vraie). Pas d'`await` dans `.map/.filter` : `Promise.all` ou `for…of`. Les écouteurs (`audit.onRecord`, timers) attrapent leurs erreurs.
- **SQL PostgreSQL** : `ON CONFLICT DO NOTHING`, `ON CONFLICT (clé) DO UPDATE SET x = EXCLUDED.x` (valeur existante qualifiée : `t.x`), `lower(x) = lower(?)` / `ILIKE` / `ORDER BY lower(name), id` pour l'insensible à la casse (index uniques sur `lower(name)`), alias camelCase **entre guillemets** (`AS "userId"`), `GROUP BY` strict, `COUNT(*) FILTER (WHERE …)` (pas de `SUM(booléen)`), division entière entre entiers (`* 1.0`), pas de `?` littéral (opérateur jsonb : `jsonb_exists`), JSON en TEXT (`::jsonb` pour ses opérateurs), doublon = `error.code === '23505'`, `ORDER BY` avec départage (`id`) dès que l'ordre compte, ids Discord liés en **chaînes**, paramètres de `LIMIT` en nombres. Les « vérifier puis écrire » (double clic) : `UPDATE … WHERE status = 'open'` puis `changes`, ou transaction + `SELECT … FOR UPDATE`.
- **Nouveau service avec état vivant** (timers, cache, lecteur) : l'ajouter à `BOT_SERVICES` ; ses méthodes appelées depuis l'API s'exécutent alors dans le bot (acteur sérialisé), ses abonnements (`subscribe`/`onChange`) passent par les événements de `src/bot/link.js` → `src/api/link.js`.
- **Permissions** : `definePermission('cat.verbe', { label, category })` dans le service ; un acteur a `actor.can('…')`. Les services vérifient eux-mêmes (`ForbiddenError`).
- **Erreurs** : `ValidationError`, `ForbiddenError`, `NotFoundError` (`src/core/errors.js`) → messages affichés tels quels à l'utilisateur, donc en français clair.
- **Audit et logs** : `audit.record({ actorId, source, action: 'categorie.verbe', guildId, target, details })`. La partie avant le point est la **catégorie de log** : il faut `logs.registerCategory(key, label)` pour qu'elle soit routable vers un salon Discord. Les titres lisibles sont dans `TITLES` de `src/core/describe.js`.
- **Variables de modèles** : service commun `src/core/variables.js` (`variables.member(guildId, userId, { fivem })`, `.server(guildId)`, `.catalog(scope)`) pour membre/serveur/date/compte FiveM (`{fivem.*}` seulement si le texte les utilise, délai max 4 s). Chaque module ajoute les siennes. Panel : `VariableButton` (`web/src/components/app/variable-picker.tsx`) insère dans le dernier champ cliqué du conteneur.
- **Émojis** : `EmojiField`/`EmojiPicker` (`web/src/components/app/emoji-picker.tsx`), valeurs unicode ou `<:nom:id>` ; autocollants : `StickerPicker`.
- **Messages de log** (`logs.log(guildId, category, message, type)`) : objet `{ title, description, fields, color, author, authorId, thumbnail, thumbnailUserId, image, url, footer }`. `color` = nom (`info`, `success`, `warning`, `danger`, `neutral`, `brand`, `purple`, `pink`, `teal`) ou hex. L'exécuteur ajoute l'émoji de catégorie, résout `authorId`/`thumbnailUserId` en avatar.
- **Données FiveM dans les messages** : ajouter une variable `{fivem.*}` exige `fivemdata.view` (`assertFivemAllowed` dans les `save`), ne garder que les clés utilisées (`fivemKeysIn`), ne jamais renvoyer `ticket.vars` au panel ni mettre les notes internes dans ce qui part sur Discord.
- **Panel** : grilles avec `grid-cols-[minmax(0,1fr)]` (sinon débordement mobile), `TabsList` qui passe à la ligne : `h-auto flex-wrap [&>button]:h-8 [&>button]:flex-none`. Vérifier au navigateur (Playwright) desktop **et** 390 px.
- **DA** : ambre `#ff9628`, noir chaud, Bahnschrift/Barlow, coins « brackets » (`brackets`, `live-dot` dans `web/src/styles/index.css`).
- Pour une fonctionnalité : service core + tests (`test/core/*.test.js`) → câblage `context.js` → routes → page panel + entrée de nav (`web/src/components/layout/nav.ts`) → commande/composants bot → catalogue → titres d'audit.

## Fonctionnalités (ce qui existe)

Réseau de serveurs, rangs et permissions synchronisés, staff sync, sanctions (modèles, appels de sanction, restrictions, rôles temporaires), automod, anti-raid, tickets v2 (formulaires, statuts, variables, transcripts HTML style Discord : `src/core/transcript.js`, copie staff avec notes internes dans `data/transcripts/`, copie membre en MP), logs par catégorie/type avec packs et miroir réseau, annonces, embeds (créateur), messages privés, onboarding/bienvenue, vérification (bouton/captcha), salons automatiques (compteur, un mot, sticky, auto-publication, médias seuls), horaires d'ouverture de salons, archives HTML de salons, sondages, giveaways, suggestions/bugs, candidatures, absences (embed Valider/Refuser), événements RP, activité staff, réunions staff (convocation, présence vocale, compte rendu), salons vocaux perso, stats Discord (messages/vocal, carte de chaleur), fiches membres réseau, commandes perso, sauvegardes, modèles de serveur, streams, musique, FiveM (statut + données), API publique à clés (+ collection Bruno), anti-nuke, boutique Tebex, annonces txAdmin + maintenance FiveM, flux RSS/TikTok, page publique, notifications du panel.

### Liens entre serveurs (`src/core/serverLinks.js`, page `/server-links`)
- Par serveur (`server_link_guilds`) : affiché ou non (**non par défaut**, pour ne jamais publier un serveur staff), nom, description, émoji, ordre, invitation `auto` (`executor.createInvite`, permanente, salon choisi ou trouvé par le bot) ou `manual` (lien vérifié par `resolveInvite`).
- Messages (`server_link_boards`) : un serveur + un salon, payload `{ content, embed }` avec `{links}` / `{count}`, modèle de ligne (`{name}` `{invite}` `{description}` `{emoji}` `{members}`), serveurs tous ou choisis, boutons lien (`upsertMessage(…, { buttons })`). Édité en place, empreinte pour ne rien renvoyer d'identique, verrou `syncing_at` (panel et tâche ne postent jamais en double).
- Catégories (`server_link_categories` : nom, émoji, couleur, ordre ; « légal », « illégal »…) : une par serveur, les messages regroupent par catégorie (`groupByCategory`, titre `categoryHeader`), filtre `categoryIds`. Présentation `layout: 'cards'` : un embed par serveur avec son logo (`payload.cards`, 10 embeds par message, suite dans `extra_ids`), boutons sous le dernier message.
- Panel : tableau glisser-déposer des Reprises réutilisé (`SortableBoard`, colonnes = catégories, lignes = serveurs repérés par leur index car les ids Discord dépassent les nombres JS) → `serverLinks.arrange(actor, [{ id, items }])` (`PUT /api/server-links/layout`). `cards` est la présentation par défaut ; `{links}` y vaut '' (les cartes font la liste).
- Présentation `layout: 'categories'` (défaut des nouveaux messages) : un embed par catégorie (titre, couleur, lignes de ses serveurs), image = mosaïque des logos (`src/core/serverLinkMosaic.js`, canvas, dessinée seulement quand le message part, jointe en `payload.files` → `attachment://logos-N.png`) ou bannière de la catégorie (`image_url`) si `logos: false`. Limites Discord gérées : 10 embeds et ~6000 caractères par message. Catégories repliables dans le panel (`SortableBoard` `collapsed`, mémorisé en localStorage).
- Images dessinées (`renderMosaic(tiles, { style, columns, names, stats, accent })`, largeur fixe 1000 px) : `tiles` (logo + nom complet), `slices` (logos en grand, coupes en diagonale), `rows` (logo, nom, description, stats), `banner` (un serveur). Réglages du message : `categoryImage` (`tiles|slices|rows|picture|none`), `serverImage` (`thumbnail|banner|none`), `imageColumns` (2 à 6), `imageNames`, `imageStats` (membres, vocal, boosts : l'image est redessinée quand ils changent). Aperçu réel dans le panel : `POST /api/server-links/image` (data URL).
- Image Docker : l'étape panel fait `npx vite build` (les types sont vérifiés par la CI), cache npm en `RUN --mount=type=cache` (BuildKit).
- Tâche toutes les 10 min (`tick`) : invitations revérifiées une fois par heure (auto : recréée, manuelle : erreur affichée), serveurs entrés/sortis du réseau. Permissions `serverlinks.view` / `.manage`.

### Formulaires posés « à la chaîne » (`src/core/formChats.js`)
- Le bot écrit une question par message et attend la réponse du membre (pas de limite de modale) : `formChats.start({ kind, userId, channelId, meta, form, intro })`, `formChats.message({ channelId, userId, content, attachments })` (événements `formChatMessage.js` pour les salons, `dmMessageCreate.js` pour les MP), `tick()` toutes les minutes. Sessions en base (`form_chats`, clé `c:<salon>` ou `u:<membre>`), rechargées par `init()` : elles survivent à un redémarrage.
- Chaque type enregistre sa fin : `formChats.register(kind, { ttl, cancel, form, done, cancelled })`. `recruitment` : `config.mode` = `channel` (défaut : salon privé créé par `createInterviewChannel`, gardé comme salon d’entretien, supprimé si abandon ou 1 h sans réponse), `chat` (MP, repli sur les fenêtres si MP fermés) ou `modal`. `ticket` : `config.formMode` = `modal` (défaut) ou `chat` (le ticket s’ouvre, `tickets.open({ ask: true })`, les réponses rejoignent le ticket à la fin).
- Salon d’une candidature (`recruit_applications.interview_state` `open|closed`, migration 015) géré comme un ticket : `recruitment.closeChannel / reopenChannel / deleteChannel(actor, id)` (rang `recruitment.vote|manage` ou rôle recruteur du poste), boutons `rc:chclose|chopen|chdel` (`sendInterviewNotice`), fermé d’office à la décision, supprimé par `recruitment.tick()` après `config.channelDeleteMinutes` (5 par défaut, 0 = jamais ; refus de Discord : erreur montrée, pas de nouvel essai automatique ; `deleteClosedChannels` = tous les salons fermés d’un serveur ; conversation envoyée en .txt dans le fil de la candidature). Les salons d’avant la migration n’ont pas de date de fermeture : jamais supprimés tout seuls.
- Dans une modale, une question fait jusqu’à 250 caractères : `modalLabel(q)` la répartit entre titre (45), description (100) ou bloc de texte au-dessus du champ (2 blocs sur 5).

### Synchro du staff (`src/core/staffSync.js`)
- Ciblée : `staffSync.schedule({ all | guilds | users | order })` regroupe les demandes 1,5 s puis ne refait que ça (`flush()` dans les tests, une seule synchro à la fois). `ranks.assign/unassign` → la personne ; `staff_sync.links`, rôle créé/renommé, serveur activé → ce serveur ; rôle seulement déplacé → ordre des rôles du serveur (`roleChanged`, ignoré 20 s après un `moveRoles` du bot) ; autre `ranks.*`, serveur principal → tout.
- Rangement des rôles par le bot **désactivé par défaut** (réglage `staffSync.orderRoles`, interrupteur en haut de la page Rôles du staff, `staffSync.setOrderEnabled`) : sans lui `alignRoles` ne fait rien, le bot donne et retire seulement. Les tests qui vérifient l’ordre l’activent dans leur `setup()`.
- Rang « placé à la main » (`ranks.free_order`, `rank.freeOrder`, migration 016, interrupteur dans la fiche du rang) : ses rôles liés ou miroirs sont toujours donnés/retirés mais jamais déplacés ; `roleArrangement(all, block, free)` range les autres autour (ils gardent leur numéro de position).
- Jamais de lecture membre par membre dans une synchro de serveur : `executor.memberRoleSnapshot(guildId, { roleIds, userIds })` répond depuis la liste complète des membres (chargée une fois par serveur, `fullMemberLists`), et `getMemberRoleIds` ne demande plus rien à Discord pour un absent d'un serveur chargé.

### Commandes et panel après l'audit de logique (v1.11.0)
- Commandes staff masquées aux membres (`setDefaultMemberPermissions(ModerateMembers)`). `/ticket` (membre) = `fermer` seulement ; gestion dans `/ticket-staff`. `/maintenance` (sorti de `/fivem`), `/fiche` (ex-`/userinfo`), `/sanction lever|modele` (ex-`/lever`, `/sanctionner`), `/aide`, `/info membre|giveaways`, `/bug` (boîtes de type bug) vs `/proposer` (type suggestion, `config.type` des boîtes).
- Erreurs montrées aux membres : `src/bot/userError.js` (« Ton rang ne te permet pas de : <label> » via `permissionLabel`), messages toujours en français tutoyé, pas de cooldown global.
- `/kick` = ce serveur par défaut (option `reseau`). Sanctions de l’anti-raid `automatic`, MP neutres, ignorées par l’éligibilité des candidatures ; une expulsion peut être retirée de l’historique.
- Panel : `web/src/components/app/confirm.tsx` (`useConfirm`, `useDiscardGuard`, `SaveBar`, `AutoSaved`, `SeeAlso`) à réutiliser pour toute action destructive, brouillon ou enregistrement. Les « Tester » envoient sans mention après confirmation.

### Ajouts de la v1.10.0
- **Anti-nuke** (`src/core/antinuke.js`, event `antinukeAuditLog.js`) : limites par action lues dans le journal d'audit Discord, comptées sur tout le réseau ; quarantaine (rôles dangereux retirés partout, rendus en 1 clic), alerte log + MP chef. **Désactivé par défaut.** Config dans `settings` `antinuke.config`.
- **Tebex** (`src/core/tebex.js`) : relève de l'API Plugin (`plugin.tebex.io`, `X-Tebex-Secret`) toutes les 2 min, clé jamais renvoyée ; acheteur → Discord via liaison manuelle mémorisée, puis base FiveM (`fivemData.findByTebexPlayer`, `users.fivem`/licence/pseudo) ; rôles par article (durée via `temp_roles`), retirés au remboursement.
- **Pont txAdmin** : ressource `fivem/brl-bridge/` (Lua) → `POST /api/fivem/events` avec une clé d'API limitée à `fivem.events` ; `src/core/fivemEvents.js` (annonces, compte à rebours, logs staff, mode maintenance, `publicState()`). `/fivem` a des sous-commandes `statut` / `maintenance`. Le HTTPS auto-signé de la prod est refusé par PerformHttpRequest : vrai certificat ou HTTP en LAN.
- **Tickets v3** : demande de fermeture (`ticket:creq:`, fermeture auto après `config.closeRequest.autoCloseHours`), réponses enregistrées (`ticket_replies`, `/ticket reponse`), première réponse + SLA (`config.sla.firstResponseMinutes`), stats (`src/core/ticketStats.js`). Les retours au panel passent par `publicTicket()` (jamais `vars`).
- **Flux** (`src/core/feeds.js`, `feedParser.js`) : RSS/Atom et TikTok via une URL RSS (RSSHub) dans la page Streams ; YouTube reste dans streams. Fetch : netGuard + DNS, 2 Mo, 10 s.
- **Page publique** `/public` (désactivée par défaut, `src/core/publicPage.js`, rendu Markdown sûr `richText.js`) et **notifications du panel** (`src/core/notifications.js` : `core.notifications.push({ permission, title, body, url, type })`, types via `registerType`, sources dans `notificationSources.js`). Pas de web push (certificat auto-signé).
- **Sécurité** : le guard se base sur `request.routeOptions.url` (`isApiRoute`), jamais sur l'URL brute ; origine vérifiée sur les websockets ; `csvCell` pour tout export CSV ; mentions par défaut `parse: ['users','roles']` sur le client ; tâches périodiques via `every()` dans `src/index.js` (pas de chevauchement).

### Musique (`src/core/music/`, `src/bot/music/`)
- yt-dlp (zip **onedir** sous Linux, décompressé par `src/bot/music/unzip.js`, car le `/tmp` du conteneur est trop petit) et ffmpeg **téléchargés dans `data/bin`** au démarrage (`.npmrc` a `ignore-scripts=true`, donc pas de binaire ffmpeg-static).
- Le son passe par `yt-dlp -o -` → ffmpeg (les URL audio directes de YouTube renvoient 403).
- `opusscript` est **épinglé en ^0.0.8** (pair de prism-media ; 0.1.x casse `npm ci`).
- Le lecteur (embed + boutons `mu:`) est posté dans le **salon écrit du vocal** ; bouton « Gérer sur le panel » (URL = `WEB_PUBLIC_URL`, `setPanelUrl` dans `src/index.js`). `/musique jouer` sans recherche fait venir le bot avec son lecteur (`music.join`).
- Discord : une seule connexion vocale par serveur et par bot.
- Recherche par plateforme (`src/core/music/platforms.js`) : yt-dlp `ytsearch`/`scsearch`/`music.youtube.com/search#songs` (titre seul en flat) ; Spotify = API Web en client credentials (`settings` `music.spotify`, secret jamais renvoyé), son joué depuis YouTube (le son Spotify est sous DRM, pas de lecture directe).

### FiveM — base de données du serveur (`src/core/fivemData.js`, `src/core/fivem/`)
- **Plus de connexion à MariaDB** : la ressource `bl_telemetry` (≥ 1.5, `server/mirror.lua`, liste dans `server/mirror_tables.lua`) pousse une copie des tables du jeu (`POST /v1/mirror`, jeton d'ingestion), stockée dans le schéma PostgreSQL `fivem` (mêmes noms de tables et de colonnes, `src/core/fivem/mirror.js`, état dans `fivem_mirror_tables`). Les requêtes sont en PostgreSQL sur `fivem.<table>` : `"userId"` entre guillemets, `= ANY(?)` pour les listes (`mirrorQuery`, `src/core/fivem/sql.js`), JSON du jeu en texte lu par `fivem.j(col)`, dates en `timestamptz`. Ajouter une table lue par le panel = l'ajouter aussi à `mirror_tables.lua`. Les tables absentes sont ignorées (`when(table, …)`). Modes de copie : journal par id, `ON UPDATE`, `CHECKSUM` (petites tables), empreinte CRC32 par ligne, ou simple comptage. Jamais copiés : `sky_phone_accounts`, colonnes ip/tokens/password/email/hwid/secret (refusées aussi par le panel). Banc d'essai du Lua : wasmoon + MySQL jetable (recréer au besoin dans le scratchpad).
- Jointures : `users.discord = 'discord:<id>'`, `players.userId = users.userid`, `admindash_sanctions.target_dbid = users.userid`, `bl_mc_sessions.user_id = users.userid`, `xt_prison.identifier = citizenid`, identifiants téléphone = citizenid, staff `admindash_staff_sessions.license` = `license:…` (comparer sans préfixe), `management_groups.grades` JSON `{ "0": { name, payment } }`.
- Page panel `/fivem-players` (« Données FiveM ») : joueurs + fiche complète, **Statistiques** croisées (`fivem/insights.js` : fréquentation, rétention, jeu × activité Discord du bot, couverture staff, justice, économie/Gini, cryptos), activité, métiers et gangs, véhicules, justice, carte, staff, économie, **Rôles Discord** (`fivemRoles.js` : liaisons métier/gang/rôle staff → rôle Discord, check des écarts + correction), **logs du jeu** (26 sources unifiées, `fivem/logSources.js`).
- Le rôle staff en jeu = dernier rôle vu en session du menu admin (pas de table d'attribution, c'est dans l'ACE du serveur).
- Bot : `/joueur` (fiche éphémère + boutons `fd:`).
- Permissions : `fivemdata.view`, `.economy`, `.inventory`, `.logs`, `.roles`, `.manage`.

### API publique (`src/core/apiKeys.js`, `src/web/apiDocs.js`, `src/web/routes/api.js`)
- Toutes les routes `/api/*` du panel acceptent `Authorization: Bearer brl_…` (clé stockée en SHA-256, affichée une fois). La clé agit **au nom de son créateur**, limitée à ses permissions choisies (`null` = toutes, suit le rang) ; `panel.access` + `api.use` exigés. Pas de contrôle CSRF pour le Bearer, 240 req/min par clé.
- `config: { apiKey: false }` réserve une route au panel (clés, sessions) ; les websockets le sont d'office.
- Audit : la source reste `panel` (CHECK SQL sur `source` dans audit/sanctions) ; `requestContext` (AsyncLocalStorage) ajoute le champ « Clé d’API » aux détails.
- Doc générée depuis le registre des routes du guard (`registerGuard` le renvoie) : `/api/api-docs`, `/api/openapi.json`, `/api/bruno.zip` ; page panel `/developer` (« API »). Le nom de route `/api*` est réservé côté serveur (404 JSON), d'où `/developer`.
- Piège Ajv : dans un `anyOf`, mettre `{ type: 'null' }` **en premier**, sinon la coercition change `null` en `0`.

## Sécurité — à ne jamais faire

- Écrire des identifiants (BDD, tokens) dans le repo : ils passent par le panel ou des variables d'environnement.
- Lire ou exposer **IP et tokens des joueurs** (`bl_mc_sessions.ip`, `.tokens`) ou la table **`sky_phone_accounts`** (emails + mots de passe en clair).
- Écrire dans la base FiveM : uniquement des `SELECT` (un test du faux pool le vérifie).
- Conseillé à l'utilisateur : utilisateur MariaDB dédié avec SELECT seul ; le mot de passe actuel a circulé dans une conversation et doit être changé.

## Tests et vérification visuelle

- Tests unitaires : `node --test` sur un vrai PostgreSQL (`test/db.js` : une base par fichier de test, vidée à chaque `createTestCore()`/`openTestDb()` par `TRUNCATE … RESTART IDENTITY`, supprimée à la fin), faux exécuteur, faux pool MySQL pour la base FiveM (`test/core/fivemData.test.js`). `test/split.test.js` fait tourner bot + API reliés par la vraie liaison ; `test/web/front.test.js` le serveur front.
- Essai complet en local : PostgreSQL + `node src/api.js` + `node src/front.js` + un faux bot (cœur + `createBotLink` + faux exécuteur), session insérée dans `sessions`, puis Playwright sur le front.
- **Jamais testé avec un vrai token Discord** : tout est validé par les tests et par un **panel de démo** (serveur Fastify réel + faux exécuteur + fausses données FiveM) lancé avec `NODE_TEST_CONTEXT=1 node demo-panel.mjs`, qui affiche `SID=…` à mettre en cookie `sid` sur `http://127.0.0.1:3001`. Ces scripts vivaient dans le scratchpad de session ; les recréer au besoin à partir de `test/helpers.js`.
- Scripts ponctuels sur la vraie base FiveM : lecture seule, identifiants en variables d'environnement, n'afficher que des formes/comptages (pas de données perso).
- Piège : les heredocs bash cassent les antislashs dans du Python/JS → écrire les scripts avec un fichier plutôt qu'un heredoc.

## Release et production

- Release : `npm version X.Y.Z --no-git-tag-version`, commit `chore: vX.Y.Z`, push `main`, puis tag `vX.Y.Z` (doit correspondre à `package.json`) et push du tag. Le workflow `release.yml` (tests sur un service PostgreSQL) construit `bot-vX.Y.Z.tar.gz` (installable depuis le panel) et pousse l'image Docker `ghcr.io/brothers-life/brothers-life-bot-discord:vX.Y.Z`. Vérifier `npx -y npm@10 ci --dry-run` avant. La première version PostgreSQL doit être **v2.0.0** (`FIRST_V2_VERSION` dans `versions.js` refuse de réinstaller une 1.x).
- Ne **pousser / publier que sur demande explicite** de l'utilisateur.
- Repo : https://github.com/Brothers-Life/Brothers-Life-Bot-Discord (privé), compte `Brothers-Life` via Git Credential Manager. `gh` n'est pas installé ; l'état d'une release se suit avec l'API GitHub (token de `git credential fill`).
- Prod : **Pterodactyl/Pelican**, accès panel par IP:port, HTTPS auto-signé, lanceur `launcher.js prod [all|bot|api|front]` (mises à jour, redémarrages, retour arrière avec restauration de la sauvegarde faite avant migration), 4 eggs dans `pterodactyl/` (tout-en-un, bot, api, front), PostgreSQL à part (l'onglet Databases ne fait que du MySQL), doc `docs/pterodactyl.md`. Ou **Docker** : `docker-compose.yml` + `.env.docker.example`. Les commandes slash se réenregistrent au démarrage.
- **webgune** (cible) : `docs/webgune.md` — `brl-db` (PostgreSQL), `brl-panel` (web, `APP_ROLE=api`, `SERVE_PANEL=true`, reçoit aussi `/v1/*` de bl_telemetry), `brl-bot` (Bot Discord, `APP_ROLE=bot`, `API_URL` interne). Image : `src/start.js` lit `APP_ROLE`. Port lu dans `PORT`. Clé API webgune : jamais dans le dépôt.
- **Télémétrie FiveM** (ex `bl-panel-api`) : `src/core/telemetry/` (tables `tel_*`, migration 002), routes `/api/telemetry/*` et `/v1/*` (jeton d'ingestion propre), reprise unique de l'ancienne base par `TELEMETRY_IMPORT_FROM`.
- **Piège** : les vues de la télémétrie passent par `scrub()` (`privacy.js`), qui retire toute clé ressemblant à un identifiant (`live`, `ip`, `license`, `discord`, `fivem`, `token`, `identifier`…) : ne jamais nommer un champ de réponse ainsi (le champ « relevé récent » s'appelle `current`).
- **bl_telemetry 1.6** (`src/core/telemetry/snapshots.js`, migration 008) : relevés toutes les 5 min `business_snapshot` / `gang_snapshot` / `money_flow` / `health_snapshot` → `tel_business_latest` + `_history` + `_totals`, `tel_gang_latest`, `tel_money_flows`, `tel_health` (pas copiés dans `tel_events`) ; vues `/api/telemetry/businesses|business|gangs|health|flows|moves`. Les autres événements (`duty`, `business_open`, `money_move`, `item_move`…) restent génériques dans `tel_events`. Le « en service » des Données FiveM vient du dernier relevé s'il a moins de 15 min (`liveBusinesses`), sinon du drapeau `onduty` des seuls personnages connectés (il reste à `true` après une déconnexion). Miroir : contenus privés seulement comptés (`COUNT_ONLY_TABLES`), colonnes secrètes ignorées (`FORBIDDEN_COLUMN`, exception `ALLOWED_COLUMNS`).
- **Pas de PostgreSQL ni Docker sur le poste de dev actuel** : les tests avec base tournent dans la CI (pousser puis suivre le run par l'API GitHub).
- Passage v1 → v2 : `node scripts/migrate-sqlite.mjs prod` (lit `data/bot.db` au schéma 43 avec `node:sqlite`, recopie tables et fichiers dans PostgreSQL en une transaction, compte les lignes, ignore les orphelines).

## Historique des versions

- **v1.0.x** : socle (réseau, rangs, panel, logs, sanctions…) + 7 premiers chantiers (specs dans `docs/superpowers/specs/`).
- **v1.1.0** : transcripts, import de rôles, annonces, tickets v2, lot communauté.
- **v1.2.x** : commandes perso, sauvegardes, activité staff, événements RP, rangs v2, absences, logs par type, modèles de sanctions, musique (v1.2.1 : yt-dlp onedir).
- **v1.3.0** : musique v2 + playlists, fiches membres enrichies, salons auto, vérification, créateur d'embeds, navbar repliable + favoris + Ctrl+K, appels de sanction, horaires de salons, archives, /info, réunions staff.
- **v1.4.0** : FiveM — fiches joueurs, page Données FiveM, logs du jeu, check des rôles Discord, bouton panel du lecteur musique.
- **v1.5.0** : statistiques FiveM croisées, `/musique jouer` sans recherche.
- **v1.5.1** : logs Discord enrichis (avatars, images supprimées, dates, couleurs, durées).
- **v1.6.0** : sélecteur d'émojis façon Discord, variables communes (membre, serveur, compte FiveM lié) partout, émojis perso et autocollants, transcripts de tickets en page web style Discord.
- **v1.7.0** : molette dans les popovers des fenêtres, sélecteur de couleur libre + styles de bouton Discord, dupliquer partout, copie du système de tickets vers un autre serveur, `{fivem.*}` réservé à `fivemdata.view` (audit).
- **v1.8.0** : API publique à clés (Bearer `brl_…`, permissions limitées, 240 req/min), page « API » du panel, OpenAPI + collection Bruno (`bruno/`).
- **v1.8.1** : émojis validés (`src/core/emoji.js`) : un émoji invalide est ignoré au lieu de faire refuser la modale/le message par Discord.
- **v1.8.2** : sélecteur d'émojis limité à Unicode ≤ 15.1 (`DISCORD_EMOJI_VERSION`, Discord refuse les plus récents) ; `showFormModal` réaffiche une modale sans émojis si Discord en refuse un.
- **v1.9.0** : recherche de musique par plateforme (YouTube, YouTube Music, SoundCloud, Spotify via l'API Web avec clés dans les réglages musique), préfixes `yt:` `ytm:` `sc:` `sp:`, plateforme par défaut.
- **v1.10.0** : fixes panneau de tickets et départ de la musique ; audit complet (faille critique d'authentification de l'API par URL encodée, websockets, SSRF, rangs/sanctions, launcher, doubles clics, ticks) ; anti-nuke, boutique Tebex, pont txAdmin + maintenance FiveM, tickets v3 (demande de fermeture, réponses enregistrées, SLA, stats), flux RSS/TikTok, page publique, notifications du panel.
- **v2.0.x** (2026-11-15, `main`, en ligne sur webgune ; pas de tag de release ; v2.0.1 : la carte Redis de `/status` dit pourquoi et à quelle adresse) : PostgreSQL, bot / API / front séparés, télémétrie et miroir FiveM, cache Redis facultatif, bl_telemetry 1.6 (entreprises, gangs, flux d'argent, santé du serveur, activités), téléphone `bl_phone_*`, page « État des services » (`/status`, `src/web/routes/status.js`, permission `status.view`).
- **v1.11.0** : suivi des suggestions (auteur, validation, historique, votants) et `/bug` séparé de `/proposer` ; audit de logique humaine : commandes staff masquées, `/ticket-staff`, `/fiche`, `/sanction lever|modele`, `/maintenance`, `/aide`, erreurs lisibles, règles corrigées (tickets, score staff, anti-raid, absences, réunions, événements, candidatures, sondages, giveaways, Tebex), panel (confirmations, brouillons, essais sans mention, menu regroupé).

## Pistes proposées, pas encore faites

- FiveM : synchro **automatique** des rôles Discord selon les métiers, signalements et logs du jeu envoyés sur Discord, sanctions/bans unifiés jeu ↔ Discord, service staff en jeu compté dans le score d'activité staff.
- Autres : entreprises/factions, tâches staff, évaluations staff, web push (exige un vrai certificat), niveaux/XP, anti-alt, rappels perso, prises de service staff + quotas, whitelist liée aux candidatures, `/report` en jeu.
