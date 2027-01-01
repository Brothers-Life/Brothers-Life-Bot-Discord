// Forbidden words, for the mini-games and the automod: a common list of insults, and the server's own words.
// Compared on whole words, so that a short word is never found inside a longer, innocent one.
import { plain } from './channelGames.js';

export const COMMON = `
pute, fils de pute, fille de pute, fdp, ntm, nique ta mere, niquer ta mere, nique ta race, nique tes morts,
nique toi, va te faire enculer, va te faire foutre, va niquer, ta mere la pute, ta mere la chienne, ta gueule, ferme ta gueule,
connard, conard, connasse, conasse, salope, salopard, encule, enculee, enculer, enfoire, enfoiree, batard, batarde, pouffiasse, poufiasse, petasse,
trou du cul, trouduc, sac a merde, sous merde, grosse merde, gros con, grosse conne, sale con, sale conne, sale chien, sale chienne,
bite, teub, zob, chatte, teuch, couille, nichon, branlette, branler, branleur, branleuse, sucer, suceur, suceuse, suce moi, suce ma bite,
pipe moi, fellation, cunnilingus, sodomie, sodomiser, ejaculer, ejaculation, gang bang, gangbang, bukkake, porno, pornhub, xvideos, xnxx, onlyfans,
pd, pede, tantouze, tafiole, tarlouze, gouine, travelo, sale gay,
negre, negresse, negro, nigger, nigga, bougnoule, bougnoul, bicot, youpin, youpine, youtre, chinetoque, bamboula, niakoue, sale noir, sale arabe,
sale juif, sale blanc, sale musulman, heil hitler, sieg heil,
suicide toi, va te suicider, va te pendre, kys,
fuck you, motherfucker, bitch, whore, slut
`.split(',').map(word => word.trim());

const LOOKALIKES = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', '@': 'a', $: 's' };
// "P.U.T.E", "puuuute", "c0nn4rd", an invisible character in the middle: read as the word they stand for
const readable = text => plain(String(text ?? '').replace(/\p{Cf}/gu, '').replace(/[01345@$]/g, c => LOOKALIKES[c]))
	.replace(/([a-z])\1{2,}/g, '$1')
	.replace(/\b[a-z](?: [a-z]\b){2,}/g, letters => letters.replaceAll(' ', ''));

export function normalizeBanned(input = {}) {
	const words = new Map();
	for (const word of (Array.isArray(input.words) ? input.words : String(input.words ?? '').split(/[\n,;]+/))) {
		const text = String(word).replace(/\s+/g, ' ').trim().slice(0, 60);
		// One letter would refuse the letters of the hangman
		if (readable(text).length > 1) words.set(readable(text), text);
	}
	return { common: input.common !== false, words: [...words.values()].slice(0, 500) };
}

// Gives a function that finds the forbidden word of a text (undefined when there is none)
export function bannedMatcher({ common, words }) {
	const list = [...new Set([...(common ? COMMON : []), ...words].map(readable))];
	return (text) => {
		const said = ` ${readable(text)} `;
		return list.find(word => said.includes(` ${word} `) || said.includes(` ${word}s `));
	};
}
