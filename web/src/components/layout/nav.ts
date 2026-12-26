import {
  CalendarDays,
  Trophy,
  DatabaseBackup,
  Wand2,
  LayoutTemplate,
  Mail,
  Gamepad2,
  Contact,
  Radio,
  Music,
  UserPlus,
  Building2,
  CalendarOff,
  Network,
  ShieldHalf,
  Users,
  ScrollText,
  History,
  SquareTerminal,
  PackageCheck,
  Gavel,
  Activity,
  ShieldAlert,
  UserSearch,
  Link2,
  LifeBuoy,
  KeySquare,
  Megaphone,
  SquareSlash,
  DoorOpen,
  Siren,
  Radiation,
  ChartColumn,
  Headphones,
  MessagesSquare,
  Vote,
  Gift,
  Lightbulb,
  ScrollText as ChangelogIcon,
  ShieldCheck,
  Hash,
  Braces,
  Shield,
  Users2,
  Sparkles,
  Store,
  LayoutGrid,
  HeartPulse,
  ArrowLeftRight,
  Cog,
  Scale,
  CalendarClock,
  Archive,
  Presentation,
  Plug,
  Wrench,
  ShoppingCart,
  Globe,
  Radar,
  Satellite,
  Wallet,
  UsersRound,
  Terminal,
  BellRing,
  ChartPie,
  MapPinned,
  Zap,
  Cpu,
  ShieldEllipsis,
  Search,
  Database,
  MessageSquareShare,
  SlidersHorizontal,
  UserCog,
  Image,
  BadgeCheck,
  MessageSquareText,
  House,
  ListChecks,
  UserCheck,
} from 'lucide-react'

export type NavEntry = {
  title: string
  // Name inside its own group of the sidebar, where the group already says the rest
  short?: string
  url: string
  icon: React.ElementType
  // What the page is for, in one plain sentence (space pages, quick search)
  about?: string
  // Entry shown only with this permission (null: every panel user)
  permission: string | null
  // Other words the quick search (Ctrl+K) should find it with
  keywords?: string
  // Active only on this exact URL (an overview whose children have entries of their own)
  exact?: boolean
}

// folded: closed at first in the sidebar (pages few people need every day)
export type NavGroup = { title: string; folded?: boolean; items: NavEntry[] }
export type NavSpace = { id: string; title: string; tagline: string; icon: React.ElementType; groups: NavGroup[] }

// One space per intention: the sidebar only shows the pages of the space being visited.
// A new page goes in the space of what people come to do, with its sentence.
export const navSpaces: NavSpace[] = [
  {
    id: 'animer',
    title: 'Animer',
    tagline: 'Donne aux gens une raison de revenir.',
    icon: Sparkles,
    groups: [
      {
        title: 'Jouer et gagner',
        items: [
          { title: 'Classements et concours', short: 'Classements', url: '/leaderboards', icon: Trophy, permission: 'leaderboards.view', keywords: 'classement top concours récompense palier meilleur ligue saison', about: 'Fais s’affronter les joueurs sur leurs heures, leur pêche ou leurs messages, avec un rôle à gagner.' },
          { title: 'Quêtes de la semaine', short: 'Quêtes', url: '/quests', icon: ListChecks, permission: 'quests.view', keywords: 'quête défi mission hebdo série objectif semaine récompense', about: 'Des petits défis chaque lundi, et une série à ne pas casser.' },
          { title: 'Salons auto et mini-jeux', url: '/channel-features', icon: Hash, permission: 'channelfeatures.view', keywords: 'compteur un mot sticky publication média jeu quiz pendu devine chaîne colis salons automatiques', about: 'Compteur, quiz, pendu, colis surprise… et les règles des salons.' },
          { title: 'Giveaways', url: '/giveaways', icon: Gift, permission: 'giveaways.view', about: 'Offre un lot et laisse le bot tirer au sort.' },
          { title: 'Sondages', url: '/polls', icon: Vote, permission: 'polls.view', about: 'Pose une question, les membres votent d’un clic.' },
        ],
      },
      {
        title: 'Se retrouver',
        items: [
          { title: 'Événements RP', url: '/rp-events', icon: CalendarDays, permission: 'rpevents.view', about: 'Annonce une soirée, compte les inscrits, rappelle l’heure.' },
          { title: 'Vie de la ville', url: '/city-life', icon: Building2, permission: 'citylife.view', keywords: 'monde connectés joueurs absent retour message privé rejoindre', about: 'Préviens quand il y a du monde en ville et prends des nouvelles des absents.' },
          { title: 'Musique', url: '/music', icon: Music, permission: 'music.use', keywords: 'youtube spotify playlist', about: 'Lance une playlist en vocal et règle le lecteur.' },
          { title: 'Vocaux personnels', url: '/voice', icon: Headphones, permission: 'voice.view', keywords: 'vocaux perso temporaire', about: 'Chacun ouvre son salon vocal et le règle lui-même.' },
        ],
      },
      {
        title: 'Grandir',
        items: [
          { title: 'Invitations', url: '/invites', icon: UserPlus, permission: 'invites.view', keywords: 'inviter invite parrainage classement top concours lien', about: 'Récompense ceux qui font venir du monde.' },
          { title: 'Rétention', url: '/retention', icon: UserCheck, permission: 'stats.view', keywords: 'nouveaux arrivées départs rester partir revenir accueillir actifs', about: 'Combien de nouveaux restent, et quand les autres partent.' },
          { title: 'Statistiques', url: '/stats', icon: ChartColumn, permission: 'stats.view', about: 'Messages, vocal, heures de pointe : ce qui bouge sur Discord.' },
        ],
      },
    ],
  },
  {
    id: 'publier',
    title: 'Publier',
    tagline: 'Écris, programme, corrige.',
    icon: Megaphone,
    groups: [
      {
        title: 'Envoyer',
        items: [
          { title: 'Annonces', url: '/announcements', icon: Megaphone, permission: 'announcements.view', keywords: 'programmer', about: 'Écris une fois, envoie sur plusieurs serveurs, maintenant ou plus tard.' },
          { title: 'Créateur d’embeds', url: '/embeds', icon: Braces, permission: 'embeds.view', keywords: 'embed message boutons', about: 'Compose un beau message avec image, couleurs et boutons.' },
          { title: 'Streams, vidéos et flux', url: '/streams', icon: Radio, permission: 'notifications.view', keywords: 'twitch youtube kick tiktok rss flux shorts', about: 'Annonce tes streamers, vidéos et flux dès qu’ils publient.' },
          { title: 'Changelog', url: '/changelog', icon: ChangelogIcon, permission: 'changelog.view', about: 'Publie les nouveautés de la ville.' },
        ],
      },
      {
        title: 'Toujours à jour',
        items: [
          { title: 'Messages dynamiques', url: '/messages', icon: MessagesSquare, permission: 'messages.view', about: 'Des messages qui se mettent à jour tout seuls : staff, règles, statut.' },
          { title: 'Liens entre serveurs', url: '/server-links', icon: Link2, permission: 'serverlinks.view', keywords: 'invitation invitations discord annuaire partenaires liens', about: 'Présente tous tes serveurs dans un seul message.' },
          { title: 'Page publique', url: '/public-page', icon: Globe, permission: 'public.manage', keywords: 'site vitrine statut règlement équipe lien', about: 'La vitrine du serveur, visible sans compte.' },
          { title: 'Messages du bot', url: '/bot-messages', icon: MessageSquareText, permission: 'botmessages.manage', keywords: 'modifier éditer lien message envoyé corriger', about: 'Corrige n’importe quel message déjà envoyé par le bot.' },
        ],
      },
    ],
  },
  {
    id: 'membres',
    title: 'Membres',
    tagline: 'Accueille, aide, retrouve quelqu’un.',
    icon: Users2,
    groups: [
      {
        title: 'Accueillir',
        items: [
          { title: 'Bienvenue et arrivées', url: '/onboarding', icon: DoorOpen, permission: 'onboarding.view', keywords: 'accueil bienvenue règlement boost départ', about: 'Le premier message, les rôles de départ, le règlement.' },
          { title: 'Rôles à réclamer', url: '/role-claims', icon: BadgeCheck, permission: 'roleclaims.view', keywords: 'rôle demande réclamer menu réaction bouton', about: 'Les membres prennent leurs rôles, tout de suite ou après ton accord.' },
          { title: 'Vérification', url: '/verification', icon: ShieldCheck, permission: 'verification.view', keywords: 'captcha nouveaux robot', about: 'Un bouton ou un captcha contre les faux comptes.' },
        ],
      },
      {
        title: 'Aider',
        items: [
          { title: 'Tickets', url: '/tickets', icon: LifeBuoy, permission: 'tickets.view', about: 'Réponds aux demandes et règle les formulaires.' },
          { title: 'Messages privés', url: '/dms', icon: Mail, permission: 'dm.view', keywords: 'mp dm', about: 'Écris à un membre au nom du bot et lis sa réponse.' },
          { title: 'Suggestions et bugs', url: '/feedback', icon: Lightbulb, permission: null, about: 'Les idées et les bugs remontés, avec les votes.' },
        ],
      },
      {
        title: 'Retrouver',
        items: [
          { title: 'Membres du réseau', url: '/people', icon: UserSearch, permission: 'members.view', keywords: 'joueur profil fiche', about: 'Retrouve quelqu’un sur tout le réseau et ouvre sa fiche.' },
        ],
      },
    ],
  },
  {
    id: 'moderer',
    title: 'Modérer',
    tagline: 'Garde les serveurs propres et sûrs.',
    icon: Shield,
    groups: [
      {
        title: 'Sanctionner',
        items: [
          { title: 'Sanctions', url: '/sanctions', icon: Gavel, permission: 'sanctions.view', keywords: 'ban bannir exclure kick timeout warn avertissement expulsion bannissement modèles', about: 'Avertis, exclus ou bannis, sur un serveur ou partout.' },
          { title: 'Appels de sanction', url: '/appeals', icon: Scale, permission: 'appeals.view', keywords: 'appel débannir contester', about: 'Relis les demandes de ceux qui contestent.' },
        ],
      },
      {
        title: 'Protéger',
        items: [
          { title: 'Automod', url: '/automod', icon: ShieldAlert, permission: 'automod.view', keywords: 'spam filtre arnaque invitation', about: 'Bloque le spam, les arnaques et les liens.' },
          { title: 'Anti-raid', url: '/antiraid', icon: Siren, permission: 'antiraid.view', keywords: 'raid lockdown comptes récents', about: 'Ferme la porte quand trop de comptes arrivent d’un coup.' },
          { title: 'Anti-nuke', url: '/antinuke', icon: Radiation, permission: 'antinuke.view', keywords: 'nuke quarantaine piratage compte staff compromis rôles', about: 'Stoppe un compte staff piraté avant les dégâts.' },
        ],
      },
      {
        title: 'Vérifier',
        items: [
          { title: 'Historique Discord', url: '/events', icon: Activity, permission: 'events.view', keywords: 'événements historique messages supprimés', about: 'Messages supprimés, arrivées, changements : tout ce qui s’est passé.' },
          { title: 'Actions du staff', url: '/audit', icon: History, permission: 'audit.view', keywords: 'audit journal', about: 'Qui a fait quoi, et quand.' },
          { title: 'Salons de logs', url: '/logs', icon: ScrollText, permission: 'logs.manage', about: 'Choisis dans quel salon arrive chaque type de log.' },
        ],
      },
    ],
  },
  {
    id: 'staff',
    title: 'Staff',
    tagline: 'L’équipe, ses rangs et sa présence.',
    icon: ShieldHalf,
    groups: [
      {
        title: 'Équipe',
        items: [
          { title: 'Recrutement', url: '/recruitment', icon: UserPlus, permission: 'recruitment.view', keywords: 'candidature', about: 'Ouvre des postes, lis les candidatures, vote.' },
          { title: 'Réunions', url: '/meetings', icon: Presentation, permission: 'meetings.view', keywords: 'réu convocation présence staff', about: 'Convoque l’équipe, note les présents, garde le compte rendu.' },
          { title: 'Absences', url: '/absences', icon: CalendarOff, permission: null, about: 'Déclare une absence et vois qui manque.' },
          { title: 'Activité du staff', url: '/staff-activity', icon: Trophy, permission: 'staffactivity.view', about: 'Qui est présent, qui décroche.' },
          { title: 'Reprises', url: '/takeovers', icon: Building2, permission: 'takeovers.view', keywords: 'entreprise groupe illégal gang reprise inscription', about: 'Les entreprises et groupes à reprendre, et les inscrits.' },
        ],
      },
      {
        title: 'Rangs et accès',
        items: [
          { title: 'Rangs', url: '/ranks', icon: ShieldHalf, permission: 'ranks.view', keywords: 'permissions niveaux', about: 'Les niveaux du staff et ce que chacun peut faire.' },
          { title: 'Rôles du staff', url: '/staff-roles', icon: Link2, permission: 'ranks.view', keywords: 'rôle discord rang synchronisation', about: 'Quel rang donne quel rôle, sur chaque serveur.' },
          { title: 'Permissions Discord', url: '/permissions', icon: KeySquare, permission: 'permsync.view', keywords: 'droits salons', about: 'Les droits Discord de chaque rang, partout pareils.' },
          { title: 'Accès au panel', url: '/members', icon: Users, permission: 'ranks.view', keywords: 'membres du panel rang direct', about: 'Qui peut entrer dans ce panel.' },
        ],
      },
    ],
  },
  {
    id: 'jeu',
    title: 'Jeu',
    tagline: 'Tout ce qui se passe en ville.',
    icon: Gamepad2,
    groups: [
      {
        title: 'Joueurs',
        items: [
          { title: 'Télémétrie · Direct', short: 'Direct', url: '/telemetry/live', icon: Satellite, permission: 'telemetry.view', keywords: 'temps réel live flux connexions morts chat', about: 'Ce qui se passe en ville, en ce moment.' },
          { title: 'FiveM · Base de données', short: 'Base de données', url: '/fivem-players', icon: Contact, permission: 'fivemdata.view', keywords: 'joueur personnage citizen véhicule plaque inventaire argent bdd base métier gang logs staff prison mdt économie activité données', about: 'Fiches des joueurs, métiers, véhicules, et rôles Discord des patrons.' },
          { title: 'Télémétrie · Joueurs', short: 'Joueurs', url: '/telemetry/players', icon: UsersRound, permission: 'telemetry.view', keywords: 'personnage citizenid fiche journal inventaire véhicules comptes liés', about: 'Le parcours d’un personnage, et son écran en direct.' },
          { title: 'Télémétrie · Recherche', short: 'Recherche', url: '/telemetry/search', icon: Search, permission: 'telemetry.view', keywords: 'chercher joueurs logs chat journaux', about: 'Un nom, une plaque, un mot : cherche partout.' },
          { title: 'Télémétrie · Suivi staff', short: 'Suivi staff', url: '/telemetry/staff', icon: UserCog, permission: 'telemetry.view', keywords: 'ban kick tp téléportation qui fait quoi txadmin', about: 'Ce que le staff fait en jeu.' },
        ],
      },
      {
        title: 'La ville',
        items: [
          { title: 'Télémétrie · Entreprises', short: 'Entreprises', url: '/telemetry/businesses', icon: Store, permission: 'telemetry.view', keywords: 'métiers gangs sociétés service ouvert fermé caisse employés', about: 'Ouvertes ou fermées, qui travaille, combien en caisse.' },
          { title: 'Télémétrie · Activités', short: 'Activités', url: '/telemetry/activities', icon: LayoutGrid, permission: 'telemetry.view', keywords: 'pêche chasse braquages gangs pôle emploi rachats fortunes boutique premium téléphone boîte de nuit locations animaux', about: 'Pêche, chasse, braquages, boutiques : ce qui marche.' },
          { title: 'Télémétrie · Économie', short: 'Économie', url: '/telemetry/economy', icon: Wallet, permission: 'telemetry.economy', keywords: 'argent masse monétaire inflation banque boutiques achats crypto sociétés', about: 'Combien d’argent circule, et chez qui.' },
          { title: 'Télémétrie · Flux d’argent', short: 'Flux d’argent', url: '/telemetry/flows', icon: ArrowLeftRight, permission: 'telemetry.economy', keywords: 'entrées sorties argent créé raisons gros mouvements objets armes', about: 'D’où vient l’argent et où il part.' },
          { title: 'Télémétrie · Statistiques', short: 'Statistiques', url: '/telemetry/stats', icon: ChartPie, permission: 'telemetry.view', keywords: 'affluence métiers gangs tueurs armes causes pic', about: 'Affluence, métiers, armes, heures de pointe.' },
          { title: 'Télémétrie · Carte des morts', short: 'Carte des morts', url: '/telemetry/deathmap', icon: MapPinned, permission: 'telemetry.view', keywords: 'carte chaleur zones captures', about: 'Les coins les plus dangereux de la ville.' },
        ],
      },
      {
        title: 'Annoncer',
        items: [
          { title: 'FiveM · Statut', short: 'Statut', url: '/fivem', icon: Gamepad2, permission: 'fivem.view', keywords: 'jeu serveur statut joueurs', about: 'Le message « serveur en ligne » et le statut du bot.' },
          { title: 'FiveM · txAdmin et maintenance', short: 'txAdmin et maintenance', url: '/fivem-events', icon: Wrench, permission: 'fivemevents.view', keywords: 'txadmin maintenance redémarrage restart reboot annonce pont bridge', about: 'Redémarrages annoncés et mode maintenance.' },
          { title: 'Télémétrie · Annonces en jeu', short: 'Annonces en jeu', url: '/telemetry/announce', icon: MessageSquareShare, permission: 'telemetry.announce', keywords: 'message joueurs notification chat', about: 'Parle aux joueurs directement en ville.' },
          { title: 'Boutique', url: '/tebex', icon: ShoppingCart, permission: 'tebex.view', keywords: 'tebex achat paiement vip remboursement', about: 'Les achats, et les rôles donnés aux acheteurs.' },
        ],
      },
      {
        title: 'Surveiller',
        items: [
          { title: 'Télémétrie · Vue d’ensemble', short: 'Vue d’ensemble', url: '/telemetry', icon: Radar, permission: 'telemetry.view', exact: true, keywords: 'fivem jeu en ligne tick disponibilité uptime erreurs', about: 'Le serveur du jeu en un coup d’œil.' },
          { title: 'Télémétrie · Alertes', short: 'Alertes', url: '/telemetry/alerts', icon: BellRing, permission: 'telemetry.view', keywords: 'anticheat serveur tombé saut d’argent rafale erreurs', about: 'Anticheat, coupures, argent suspect.' },
          { title: 'Télémétrie · Sécurité', short: 'Sécurité', url: '/telemetry/security', icon: ShieldEllipsis, permission: 'telemetry.view', keywords: 'actions staff connexions explosions morts', about: 'Explosions, connexions et actions sensibles.' },
          { title: 'Télémétrie · Logs', short: 'Logs', url: '/telemetry/logs', icon: Terminal, permission: 'telemetry.logs', keywords: 'console chat commandes erreurs', about: 'La console et les commandes du jeu.' },
        ],
      },
      {
        title: 'Technique',
        folded: true,
        items: [
          { title: 'Télémétrie · Santé du serveur', short: 'Santé du serveur', url: '/telemetry/health', icon: HeartPulse, permission: 'telemetry.view', keywords: 'ping hitchs joueurs file d’attente requêtes lentes déconnexions connexions', about: 'Ping, saccades et requêtes lentes.' },
          { title: 'Télémétrie · Performances', short: 'Performances', url: '/telemetry/perf', icon: Zap, permission: 'telemetry.view', keywords: 'fps tick mlo intérieurs zones entités profiler ressources optimiser', about: 'Les zones et les scripts qui font perdre des images.' },
          { title: 'Télémétrie · Scripts', short: 'Scripts', url: '/telemetry/scripts', icon: Cpu, permission: 'telemetry.view', keywords: 'ressources erreurs hitch ralentissements redémarrages', about: 'Les ressources qui plantent ou ralentissent.' },
          { title: 'Télémétrie · Archives', short: 'Archives', url: '/telemetry/archives', icon: Archive, permission: 'telemetry.logs', keywords: 'anciens logs archivés compressés mois télécharger historique', about: 'Les vieux logs, à télécharger par mois.' },
          { title: 'Télémétrie · Réception des données', short: 'Réception des données', url: '/telemetry/ingest', icon: Database, permission: 'telemetry.view', keywords: 'ingestion bl_telemetry reçu manquant miroir tables événements perdu', about: 'Vérifie que le jeu envoie bien ses données.' },
          { title: 'Télémétrie · Base de données', short: 'Base de données', url: '/telemetry/db', icon: Database, permission: 'telemetry.view', keywords: 'tables lignes taille fortunes bans', about: 'La taille des tables du jeu.' },
          { title: 'Télémétrie · Réglages', short: 'Réglages', url: '/telemetry/settings', icon: SlidersHorizontal, permission: 'telemetry.manage', keywords: 'jeton token ingestion seuils conservation fuseau', about: 'Jeton, seuils d’alerte et durée de conservation.' },
          { title: 'FiveM · Images', short: 'Images', url: '/media', icon: Image, permission: 'fivemdata.view', keywords: 'médias images icônes objets véhicules inventaire voitures', about: 'Les images des objets et des véhicules.' },
        ],
      },
    ],
  },
  {
    id: 'reglages',
    title: 'Réglages',
    tagline: 'Les serveurs, les commandes et le bot.',
    icon: Cog,
    groups: [
      {
        title: 'Serveurs',
        items: [
          { title: 'Serveurs', url: '/network', icon: Network, permission: 'network.view', about: 'Les serveurs reliés au bot, et le principal.' },
          { title: 'Modèles de serveur', url: '/templates', icon: LayoutTemplate, permission: 'templates.view', about: 'Copie la structure d’un serveur vers un autre.' },
          { title: 'Sauvegardes', url: '/backups', icon: DatabaseBackup, permission: 'backups.view', keywords: 'backup restaurer', about: 'Reviens en arrière si un salon ou un rôle a disparu.' },
          { title: 'Archives de salons', url: '/archives', icon: Archive, permission: 'archives.view', keywords: 'export sauvegarde html transcript', about: 'Garde une copie lisible d’un salon.' },
          { title: 'Horaires des salons', url: '/channel-schedules', icon: CalendarClock, permission: 'schedules.view', keywords: 'ouvrir fermer heure date programmer', about: 'Des salons qui ouvrent et ferment à heure fixe.' },
        ],
      },
      {
        title: 'Commandes',
        items: [
          { title: 'Commandes', url: '/commands', icon: SquareSlash, permission: null, keywords: 'slash', about: 'Tout ce qu’on peut taper avec /.' },
          { title: 'Commandes perso', url: '/custom-commands', icon: Wand2, permission: 'customcommands.view', about: 'Crée tes propres commandes, sans code.' },
        ],
      },
      {
        title: 'Système',
        items: [
          { title: 'État des services', url: '/status', icon: HeartPulse, permission: 'status.view', keywords: 'statut santé panne bot redis base de données cache uptime', about: 'Bot, base, stockage : tout va bien ?' },
          { title: 'Console', url: '/console', icon: SquareTerminal, permission: 'console.view', about: 'Le journal technique du bot.' },
          { title: 'Versions', url: '/versions', icon: PackageCheck, permission: 'versions.view', keywords: 'mise à jour', about: 'Mises à jour et retour en arrière.' },
          { title: 'API', url: '/developer', icon: Plug, permission: 'api.use', keywords: 'clé token bruno développeur intégration openapi', about: 'Des clés pour relier d’autres outils.' },
        ],
      },
    ],
  },
]

export const homeEntry: NavEntry = { title: 'Accueil', url: '/', icon: House, permission: null, keywords: 'vue d’ensemble tableau de bord' }

// Things people come to do most, on the home page
export const quickActions: { label: string; url: string }[] = [
  { label: 'Répondre aux tickets', url: '/tickets' },
  { label: 'Lancer un concours', url: '/leaderboards' },
  { label: 'Ouvrir un mini-jeu', url: '/channel-features' },
  { label: 'Écrire une annonce', url: '/announcements' },
  { label: 'Chercher un membre', url: '/people' },
  { label: 'Sanctionner', url: '/sanctions' },
  { label: 'Voir la ville en direct', url: '/telemetry/live' },
  { label: 'Préparer une soirée RP', url: '/rp-events' },
]

export const isActive = (url: string, pathname: string, exact = false) => (url === '/' || exact ? pathname === url : pathname === url || pathname.startsWith(`${url}/`) || pathname.startsWith(`${url}.`))

// The spaces and pages this person may open
export function visibleSpaces(can: (permission: string) => boolean): NavSpace[] {
  return navSpaces
    .map((space) => ({ ...space, groups: space.groups.map((group) => ({ ...group, items: group.items.filter((item) => item.permission === null || can(item.permission)) })).filter((group) => group.items.length) }))
    .filter((space) => space.groups.length)
}

export const pagesOf = (space: NavSpace) => space.groups.flatMap((group) => group.items)

// The space a page belongs to (null: home, profile…)
export function spaceOf(spaces: NavSpace[], pathname: string): NavSpace | null {
  return spaces.find((space) => pathname === `/space/${space.id}` || pagesOf(space).some((item) => isActive(item.url, pathname, item.exact))) ?? null
}
