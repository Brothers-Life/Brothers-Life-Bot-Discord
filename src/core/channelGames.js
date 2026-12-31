// Games played by writing in a channel, next to the counting and the one-word story (channelFeatures.js).
// The state of a game is changed before anything is awaited: two answers at the same moment cannot both win.
// What must not be shown before the end (word, number, answer) is under state.secret: the panel never gets it.
export const GAMES = {
	wordchain: 'Chaîne de mots',
	guess: 'Nombre mystère',
	hangman: 'Pendu collectif',
	scramble: 'Mot mélangé',
	quiz: 'Quiz',
	drop: 'Colis surprise',
};
const MINUTE = 60_000;
const DROP_LIFE = 5 * MINUTE;
const LIVES = 8;

export const WORDS = `
ambulance aeroport appartement armurerie autoroute avocat banque barrage bateau bijouterie blanchisserie boulanger brigade
cambriolage camion capitaine cargaison casino chantier chasseur chirurgien commissaire commissariat concessionnaire conducteur
contrat contravention convoi coffre couteau crochetage depanneuse detective docteur douanier echange embuscade enquete
entrepot entreprise epicerie equipage essence evasion facture ferrailleur frontiere fugitif garagiste garage gouverneur
helicoptere hopital immeuble immobilier incendie indice infirmier informateur inspecteur journaliste juge juriste
licence livraison livreur logement magasin mairie mecanicien medecin menottes ministre moteur motard municipal
negociation notaire olympique otage parachute parking passager patrouille permis pecheur perquisition pilote plage
plaque policier pompier port prison procureur proprietaire quartier radio rancon recolte remorque restaurant
restauration saisie salaire sheriff sirene station supermarche taxi telephone temoin tribunal tunnel uniforme
urgence vehicule vendeur verdict vestiaire victime villa vitesse voisin voiture volant
aventure bouclier boussole cascade chocolat citadelle cuisine dragon escalier fantome galaxie horloge jungle labyrinthe
lanterne montagne mystere orchestre papillon pyramide royaume sorcier tempete tresor univers volcan
`.trim().split(/\s+/);

// question | accepted answers separated by ;
export const QUESTIONS = `
Quelle est la capitale de l’Australie ? | Canberra
Quelle est la capitale du Canada ? | Ottawa
Quelle est la capitale du Portugal ? | Lisbonne
Quelle est la capitale du Japon ? | Tokyo
Quelle est la capitale du Maroc ? | Rabat
Quelle est la capitale de la Suisse ? | Berne
Quelle est la capitale du Brésil ? | Brasilia
Quelle est la capitale de la Turquie ? | Ankara
Quel est le plus grand océan du monde ? | Pacifique ; océan Pacifique
Quel est le plus haut sommet du monde ? | Everest ; mont Everest
Quel fleuve traverse Paris ? | Seine
Quel fleuve traverse Londres ? | Tamise
Quel est le plus petit pays du monde ? | Vatican ; cité du Vatican
Dans quel pays se trouve le Machu Picchu ? | Pérou
Dans quelle ville se trouve le Colisée ? | Rome
Dans quelle ville américaine se trouve la statue de la Liberté ? | New York
Combien y a-t-il d’États aux États-Unis ? | 50 ; cinquante
Quelle planète est surnommée la planète rouge ? | Mars
Quelle est la plus grande planète du système solaire ? | Jupiter
Quelle est la planète la plus proche du Soleil ? | Mercure
Quel est le symbole chimique de l’or ? | Au
Quel est le symbole chimique du fer ? | Fe
Quel gaz les plantes absorbent-elles pour la photosynthèse ? | dioxyde de carbone ; CO2 ; gaz carbonique
Combien d’os compte le corps d’un adulte ? | 206
Quel est l’organe qui pompe le sang ? | coeur
Combien de pattes a une araignée ? | 8 ; huit
Quel est l’animal terrestre le plus rapide ? | guépard
Quel est le plus grand animal du monde ? | baleine bleue
Comment appelle-t-on le petit du cheval ? | poulain
En quelle année a eu lieu la prise de la Bastille ? | 1789
En quelle année le mur de Berlin est-il tombé ? | 1989
En quelle année l’homme a-t-il marché sur la Lune pour la première fois ? | 1969
En quelle année a coulé le Titanic ? | 1912
Qui a peint la Joconde ? | Léonard de Vinci ; De Vinci ; Vinci
Qui a écrit Les Misérables ? | Victor Hugo ; Hugo
Qui a peint Guernica ? | Picasso ; Pablo Picasso
Qui a formulé la théorie de la relativité ? | Einstein ; Albert Einstein
Combien de joueurs une équipe de football aligne-t-elle sur le terrain ? | 11 ; onze
Quel pays a gagné la Coupe du monde de football 2018 ? | France
Quel pays a gagné la Coupe du monde de football 2022 ? | Argentine
Tous les combien d’années ont lieu les Jeux olympiques d’été ? | 4 ; quatre ; 4 ans ; quatre ans
Combien de cases compte un échiquier ? | 64
Combien de cartes compte un jeu classique, sans les jokers ? | 52
Combien de côtés a un hexagone ? | 6 ; six
Combien font 12 × 12 ? | 144
Combien de minutes y a-t-il dans une journée ? | 1440
Quelle est la racine carrée de 81 ? | 9 ; neuf
Dans GTA V, dans quelle ville se passe l’histoire ? | Los Santos
Dans GTA V, comment s’appelle le chien de Franklin et Lamar ? | Chop
Quel personnage de GTA V vit dans une caravane à Sandy Shores ? | Trevor ; Trevor Philips
Quel studio développe la série GTA ? | Rockstar ; Rockstar Games ; Rockstar North
Dans quelle ville fictive se passe GTA Vice City ? | Vice City
Quelle marque de voiture a pour emblème un cheval cabré ? | Ferrari
Quelle marque de voiture a pour emblème un taureau ? | Lamborghini
Quelle marque de voiture a pour emblème quatre anneaux ? | Audi
De quel pays vient la marque Toyota ? | Japon
De quel pays vient la marque Volvo ? | Suède
Quel numéro européen appelle toutes les urgences ? | 112
En France, quel numéro appelle les pompiers ? | 18
En France, quel numéro appelle le SAMU ? | 15
Quel métal est liquide à température ambiante ? | mercure
De quelle couleur est une émeraude ? | vert ; verte
Avec quel fruit fait-on le guacamole ? | avocat
De quel pays vient la pizza ? | Italie
`.trim();

// "Le Cœur !" -> "coeur": what an answer is compared on
export const plain = value => String(value ?? '').toLowerCase().replaceAll('œ', 'oe').replaceAll('æ', 'ae').normalize('NFD').replace(/\p{M}/gu, '').replace(/[’']/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const answer = value => plain(value).replace(/^(?:(?:le|la|les|l|un|une|des|du|de|d|en|au|aux|c est) )+/, '');

export function parseQuestions(value) {
	return String(value ?? '').split('\n').map((line) => {
		const cut = line.indexOf('|');
		if (cut < 0) return null;
		const answers = line.slice(cut + 1).split(';').map(a => a.trim()).filter(a => answer(a));
		const question = line.slice(0, cut).trim();
		return question && answers.length ? { question: question.slice(0, 300), answers } : null;
	}).filter(Boolean);
}
const BANK = parseQuestions(QUESTIONS);

const int = (value, min, max, fallback) => {
	const n = Math.round(Number(value));
	return Number.isFinite(n) && value !== null && value !== '' && value !== undefined ? Math.min(max, Math.max(min, n)) : fallback;
};
const wordsOf = value => [...new Set(String(value ?? '').split(/[\n,;]+/).map(w => plain(w)).filter(w => /^[a-z]{4,20}$/.test(w)))].slice(0, 500);

export function normalizeGame(kind, input) {
	switch (kind) {
	case 'wordchain': return { minLength: int(input.minLength, 2, 10, 3), resetOnFail: Boolean(input.resetOnFail) };
	case 'guess': return { max: int(input.max, 10, 1_000_000, 1000), points: int(input.points, 1, 100, 10) };
	case 'hangman':
	case 'scramble': return { points: int(input.points, 1, 100, 10), words: wordsOf(input.words).join('\n'), onlyOwn: Boolean(input.onlyOwn) && wordsOf(input.words).length > 0 };
	case 'quiz': {
		const questions = String(input.questions ?? '').slice(0, 40_000);
		return { points: int(input.points, 1, 100, 10), minutes: int(input.minutes, 1, 1440, 10), questions, onlyOwn: Boolean(input.onlyOwn) && parseQuestions(questions).length > 0 };
	}
	case 'drop': {
		const minMinutes = int(input.minMinutes, 5, 1440, 30);
		return { minMinutes, maxMinutes: Math.max(minMinutes, int(input.maxMinutes, 5, 2880, 120)), points: int(input.points, 1, 100, 10) };
	}
	default: return null;
	}
}

// The counting and the word chain follow each other: the last messages keep what was there before them, so that a
// deleted one no longer counts
const TRAIL = 100;
const GRACE = 30_000;
export function remember(state, m, keys, extra = {}) {
	state.trail = [...(state.trail ?? []), { id: m.messageId, before: Object.fromEntries(keys.map(key => [key, state[key] ?? null])), ...extra }].slice(-TRAIL);
}
// Deleted in the middle: the rest stands, until those after it are deleted too. Gives how far the game went back
export function undo(state, ids, at) {
	const trail = state.trail ?? [];
	let found = false;
	for (const entry of trail.filter(e => ids.has(e.id))) entry.gone = found = true;
	let back = 0;
	for (; trail.at(-1)?.gone; back++) {
		const { before, word } = trail.pop();
		Object.assign(state, before);
		if (word) state.used = (state.used ?? []).filter(w => w !== word);
	}
	if (back) state.undoneAt = at;
	return { found, back };
}
// Whoever answered the message that has just gone could not know: their mistake breaks nothing
export const justUndone = (state, at) => at - (state.undoneAt ?? -Infinity) < GRACE;

export function createChannelGames({ executor, save, score, logger = console, now = Date.now, random = Math.random }) {
	const pick = list => list[Math.floor(random() * list.length)];
	const react = (m, emoji) => executor.react(m.channelId, m.messageId, emoji).catch(() => undefined);
	const post = (f, { title = null, text }) => executor.sendMessage(f.channelId, {
		payload: { content: '', embed: { enabled: true, title, description: text, color: '#ff9628', fields: [] } }, files: [], mentionUserIds: [],
	});
	const tell = (f, m, text) => executor.sendTemporary(f.channelId, `<@${m.authorId}> ${text}`, 6000).catch(() => undefined);
	const points = n => `**+${n}** point${n > 1 ? 's' : ''}`;

	// Never one of the last draws again
	function draw(f, pool, keyOf = x => x) {
		const recent = new Set(f.state.recent ?? []);
		const fresh = pool.filter(x => !recent.has(keyOf(x)));
		const chosen = pick(fresh.length ? fresh : pool);
		f.state.recent = [...(f.state.recent ?? []), keyOf(chosen)].slice(-Math.min(60, Math.floor(pool.length / 2)));
		return chosen;
	}
	const poolOf = f => (f.config.onlyOwn ? wordsOf(f.config.words) : [...new Set([...WORDS.map(plain), ...wordsOf(f.config.words)])]);

	const spaced = (word, found) => [...word].map(c => (found.includes(c) ? c.toUpperCase() : '_')).join(' ');
	const hangmanText = s => `\`\`\`\n${spaced(s.secret.word, s.found)}\n\`\`\`\n${'❤️'.repeat(LIVES - s.wrong.length)}${'🖤'.repeat(s.wrong.length)}${s.wrong.length ? `\nPas dedans : ${s.wrong.map(c => c.toUpperCase()).join(' ')}` : ''}`;

	// The board moves down with the conversation: the old one goes away
	const boards = new Map();
	function board(f, title, text) {
		// One at a time per channel: two letters at once would both replace the same board and leave one behind
		const run = (boards.get(f.channelId) ?? Promise.resolve()).catch(() => undefined).then(() => replaceBoard(f, title, text));
		boards.set(f.channelId, run);
		return run;
	}
	async function replaceBoard(f, title, text) {
		const previous = f.state.messageId;
		f.state.messageId = await post(f, { title, text });
		await save(f);
		if (previous) await executor.deleteMessage(f.channelId, previous).catch(() => undefined);
	}

	// A new round of a game that has one
	const begin = {
		async wordchain(f) {
			if (f.state.last) return;
			const first = pick(poolOf({ config: {} }));
			Object.assign(f.state, { last: first, used: [first], length: 1, lastUserId: null, trail: [] });
			await save(f);
			await post(f, { title: '🔗 Chaîne de mots', text: `Chaque mot commence par la **dernière lettre** du mot d’avant, sans jamais répéter un mot. Une personne à la fois.\n\nPremier mot : **${first}**. À vous : un mot en **${first.at(-1).toUpperCase()}** !` });
		},
		async guess(f) {
			if (f.state.secret) return;
			f.state.secret = { target: 1 + Math.floor(random() * f.config.max) };
			f.state.tries = 0;
			await save(f);
			await post(f, { title: '🔢 Nombre mystère', text: `Je pense à un nombre entre **1** et **${f.config.max.toLocaleString('fr-FR')}**. Écris le tien : ⬆️ c’est plus, ⬇️ c’est moins, 🔥 tu brûles.` });
		},
		async hangman(f) {
			if (f.state.secret) return;
			Object.assign(f.state, { secret: { word: draw(f, poolOf(f)) }, found: [], wrong: [], messageId: null, players: [] });
			await save(f);
			await board(f, '🪢 Pendu : trouvez le mot ensemble', `${hangmanText(f.state)}\nÉcris une lettre, ou le mot entier si tu l’as.`);
		},
		async scramble(f) {
			if (f.state.secret) return;
			const word = draw(f, poolOf(f));
			let mixed = word;
			for (let i = 0; i < 20 && mixed === word; i++) mixed = [...word].map(c => [random(), c]).sort((a, b) => a[0] - b[0]).map(x => x[1]).join('');
			Object.assign(f.state, { secret: { word }, mixed, askedAt: now(), hinted: false, active: false });
			await save(f);
			await post(f, { title: '🔀 Mot mélangé', text: `Quel mot se cache derrière **${mixed.toUpperCase()}** ? Le premier qui l’écrit gagne.` });
		},
		async quiz(f) {
			if (f.state.secret) return;
			const own = parseQuestions(f.config.questions);
			const { question, answers } = draw(f, f.config.onlyOwn ? own : [...BANK, ...own], q => q.question.slice(0, 60));
			Object.assign(f.state, { secret: { answers }, question, askedAt: now(), active: false });
			await save(f);
			await post(f, { title: '❓ Quiz', text: `${question}\n\nLe premier qui répond juste gagne ${points(f.config.points)}.` });
		},
		async drop(f) {
			plan(f);
			await save(f);
		},
	};
	function plan(f) {
		const { minMinutes, maxMinutes } = f.config;
		f.state.nextAt = now() + (minMinutes + random() * (maxMinutes - minMinutes)) * MINUTE;
		f.state.active = false;
		f.state.parcel = null;
	}

	const handlers = {
		async wordchain(f, m) {
			const s = f.state;
			const raw = m.content.trim();
			const word = plain(raw);
			if (/\s/.test(raw) || !/^[a-z]+$/.test(word)) return executor.deleteMessage(m.channelId, m.messageId).catch(() => undefined);
			const letter = s.last?.at(-1) ?? word[0];
			const used = (s.used ?? []).includes(word);
			const problem = s.lastUserId === m.authorId ? 'laisse quelqu’un d’autre jouer.' : word.length < f.config.minLength ? `il faut au moins ${f.config.minLength} lettres.`
				: word[0] !== letter ? `il faut un mot qui commence par **${letter.toUpperCase()}**.` : used ? `**${word}** a déjà été joué.` : null;
			if (problem && (!f.config.resetOnFail || s.lastUserId === m.authorId || justUndone(s, now()))) {
				await executor.deleteMessage(m.channelId, m.messageId).catch(() => undefined);
				return tell(f, m, problem);
			}
			if (problem) {
				const length = s.length ?? 0;
				Object.assign(s, { last: null, used: [], length: 0, lastUserId: null, trail: [] });
				await save(f);
				await react(m, '❌');
				await post(f, { text: `💥 <@${m.authorId}> casse la chaîne à **${length}** mots : ${problem} Record : **${s.best ?? 0}**.` });
				return begin.wordchain(f);
			}
			const length = (s.length ?? 0) + 1;
			remember(s, m, ['last', 'length', 'best', 'lastUserId'], { word });
			// The memory of the words has a limit: an old word may come back after 2000 others
			Object.assign(s, { last: word, used: [...(s.used ?? []), word].slice(-2000), length, best: Math.max(s.best ?? 0, length), lastUserId: m.authorId });
			await save(f);
			await score(f, m, 1);
			await react(m, length % 50 === 0 ? '🎉' : '✅');
		},

		async guess(f, m) {
			const s = f.state;
			const text = m.content.trim().replace(/\s/g, '');
			if (!s.secret || !/^\d{1,9}$/.test(text)) return;
			const value = Number(text);
			const { target } = s.secret;
			s.tries = (s.tries ?? 0) + 1;
			if (value !== target) {
				await save(f);
				await react(m, value < target ? '⬆️' : '⬇️');
				if (Math.abs(value - target) <= Math.max(1, Math.round(f.config.max / 100))) await react(m, '🔥');
				return;
			}
			const { tries } = s;
			s.secret = null;
			s.rounds = (s.rounds ?? 0) + 1;
			await score(f, m, f.config.points, true);
			await react(m, '🎉');
			await post(f, { text: `🎯 <@${m.authorId}> trouve **${target}** ! Il a fallu ${tries} essai${tries > 1 ? 's' : ''} à tout le monde. ${points(f.config.points)}` });
			return begin.guess(f);
		},

		async hangman(f, m) {
			const s = f.state;
			const text = plain(m.content);
			if (!s.secret || !/^[a-z]+$/.test(text)) return;
			const { word } = s.secret;
			const whole = text === word;
			if (text.length > 1 && !whole) {
				// Another word of the same length is a try; anything else is conversation
				if (text.length !== word.length) return;
				return react(m, '❌');
			}
			if (!whole && (s.found.includes(text) || s.wrong.includes(text))) return react(m, '♻️');
			if (!whole && !word.includes(text)) {
				s.wrong.push(text);
				if (s.wrong.length < LIVES) {
					await react(m, '❌');
					return board(f, '🪢 Pendu', hangmanText(s));
				}
				s.secret = null;
				await save(f);
				await post(f, { title: '💀 Perdu', text: `Le mot était **${word}**. On recommence !` });
				return begin.hangman(f);
			}
			const missing = new Set([...word].filter(c => !s.found.includes(c)));
			if (!whole) {
				s.found.push(text);
				missing.delete(text);
			}
			s.players = [...new Set([...(s.players ?? []), m.authorId])];
			if (!whole && missing.size) {
				await score(f, m, 1);
				await react(m, '✅');
				return board(f, '🪢 Pendu', hangmanText(s));
			}
			const team = s.players;
			s.secret = null;
			s.rounds = (s.rounds ?? 0) + 1;
			await score(f, m, f.config.points, true);
			await react(m, '🎉');
			await post(f, { title: '🎉 Trouvé', text: `Le mot était **${word}**, terminé par <@${m.authorId}> (${points(f.config.points)})${team.length > 1 ? ` avec l’aide de ${team.length - 1} joueur${team.length > 2 ? 's' : ''}` : ''}.` });
			return begin.hangman(f);
		},

		async scramble(f, m) {
			const s = f.state;
			s.active = true;
			if (!s.secret || plain(m.content) !== s.secret.word) return;
			const { word } = s.secret;
			s.secret = null;
			s.rounds = (s.rounds ?? 0) + 1;
			await score(f, m, f.config.points, true);
			await react(m, '🎉');
			await post(f, { text: `🔀 <@${m.authorId}> trouve **${word}** en ${Math.max(1, Math.round((now() - s.askedAt) / 1000)).toLocaleString('fr-FR')} s. ${points(f.config.points)}` });
			return begin.scramble(f);
		},

		async quiz(f, m) {
			const s = f.state;
			s.active = true;
			if (!s.secret || !s.secret.answers.some(a => answer(a) === answer(m.content))) return;
			const [good] = s.secret.answers;
			s.secret = null;
			s.rounds = (s.rounds ?? 0) + 1;
			await score(f, m, f.config.points, true);
			await react(m, '🎉');
			await post(f, { text: `✅ Bonne réponse de <@${m.authorId}> : **${good}**. ${points(f.config.points)}` });
			return begin.quiz(f);
		},

		// In any channel, next to the conversation: a parcel falls now and then, the first to write its code gets it
		async drop(f, m) {
			const s = f.state;
			s.active = true;
			const { parcel } = s;
			if (!parcel || now() > parcel.until || m.content.trim().toUpperCase() !== parcel.code) return;
			plan(f);
			s.rounds = (s.rounds ?? 0) + 1;
			await save(f);
			await score(f, m, parcel.points, true);
			await react(m, '📦');
			await executor.deleteMessage(f.channelId, parcel.messageId).catch(() => undefined);
			await post(f, { text: `📦 <@${m.authorId}> ramasse le ${parcel.label}. ${points(parcel.points)}` });
		},
	};

	const CODE = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
	const ticks = {
		// Nobody finds: a hint, then the answer. Nothing moves in a channel where nobody writes
		async scramble(f) {
			const s = f.state;
			if (!s.secret) return begin.scramble(f);
			const age = now() - s.askedAt;
			if (!s.active || age < 5 * MINUTE) return;
			if (!s.hinted) {
				s.hinted = true;
				await save(f);
				return post(f, { text: `💡 **${s.mixed.toUpperCase()}** commence par **${s.secret.word.slice(0, 2).toUpperCase()}**.` });
			}
			if (age < 15 * MINUTE) return;
			const { word } = s.secret;
			s.secret = null;
			await post(f, { text: `⌛ Personne n’a trouvé : c’était **${word}**.` });
			return begin.scramble(f);
		},
		async quiz(f) {
			const s = f.state;
			if (!s.secret) return begin.quiz(f);
			if (!s.active || now() - s.askedAt < f.config.minutes * MINUTE) return;
			const [good] = s.secret.answers;
			s.secret = null;
			await post(f, { text: `⌛ La réponse était **${good}**. Question suivante !` });
			return begin.quiz(f);
		},
		async drop(f) {
			const s = f.state;
			if (s.parcel) {
				if (now() <= s.parcel.until) return;
				const { messageId } = s.parcel;
				plan(f);
				await save(f);
				return executor.deleteMessage(f.channelId, messageId).catch(() => undefined);
			}
			// Waits for someone to talk: a parcel in an empty channel is for nobody
			if (!s.nextAt || now() < s.nextAt || !s.active) return;
			const luck = random();
			const [label, factor] = luck > 0.97 ? ['colis **légendaire** 🟡', 10] : luck > 0.8 ? ['colis **rare** 🟣', 3] : ['colis', 1];
			const code = Array.from({ length: 5 }, () => pick(CODE)).join('');
			const parcel = { code, label, points: f.config.points * factor, until: now() + DROP_LIFE, messageId: null };
			s.parcel = parcel;
			parcel.messageId = await post(f, { title: '📦 Un colis vient de tomber', text: `Le premier qui écrit **${code}** ramasse ce ${label} : ${points(parcel.points)}. Il disparaît <t:${Math.round(parcel.until / 1000)}:R>.` });
			await save(f);
		},
	};
	const recover = {
		guess: f => (f.state.secret ? null : begin.guess(f)),
		hangman: f => (f.state.secret ? null : begin.hangman(f)),
		wordchain: f => (f.state.last ? null : begin.wordchain(f)),
	};

	// A first message that could not be posted: the game is not started, the next minute tries again
	for (const [kind, run] of Object.entries(begin)) {
		begin[kind] = async (f) => {
			const fresh = !f.state.secret && !f.state.last;
			try {
				await run(f);
			}
			catch (error) {
				if (fresh) {
					Object.assign(f.state, { secret: null, last: null });
					await save(f).catch(() => undefined);
				}
				throw error;
			}
		};
	}

	const busy = new Set();
	return {
		handlers,
		// The answer looked for is never a forbidden word: the bot asked for it
		isAnswer(f, m) {
			const { word, answers } = f.state.secret ?? {};
			return word === plain(m.content) || Boolean(answers?.some(a => answer(a) === answer(m.content)));
		},
		// Saved on the panel: a game that has not started starts, one under way goes on
		start(f) {
			// The number to find no longer fits the new limit
			if (f.kind === 'guess' && f.state.secret?.target > f.config.max) f.state.secret = null;
			return (f.kind === 'drop' ? (f.state.nextAt ? null : begin.drop(f)) : f.state.secret || f.state.last ? null : begin[f.kind](f));
		},

		async tick(features) {
			for (const f of features) {
				const run = ticks[f.kind] ?? recover[f.kind];
				const key = `${f.channelId}:${f.kind}`;
				if (!run || busy.has(key)) continue;
				busy.add(key);
				try {
					await run(f);
				}
				catch (error) {
					logger.warn(`Channel game ${f.kind} failed:`, error.message);
				}
				finally {
					busy.delete(key);
				}
			}
		},
	};
}
