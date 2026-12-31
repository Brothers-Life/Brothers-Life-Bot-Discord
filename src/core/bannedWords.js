// Words refused in the mini-games: a common list of insults, and the server's own words.
// Compared on whole words, so that a short word is never found inside a longer, innocent one.
import { plain } from './channelGames.js';

export const COMMON = `
connard, conard, connasse, conasse, salope, salopard, pute, fils de pute, fdp, ntm, nique ta mere, nique ta race,
encule, enculee, enculer, batard, pouffiasse, petasse, ta gueule, pd, pede, tantouze, tafiole, tarlouze, gouine,
negre, negro, bougnoule, bicot, youpin, youtre, chinetoque, bamboula, sale noir, sale arabe, sale juif, heil hitler,
suicide toi, va te suicider, kys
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

export function bannedMatcher({ common, words }) {
	const list = [...new Set([...(common ? COMMON : []), ...words].map(readable))];
	return (text) => {
		const said = ` ${readable(text)} `;
		return list.some(word => said.includes(` ${word} `) || said.includes(` ${word}s `));
	};
}
