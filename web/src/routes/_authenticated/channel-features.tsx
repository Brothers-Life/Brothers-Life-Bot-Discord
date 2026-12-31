import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleHelp, Hash, Image, Link2, Megaphone, Package, Pencil, Pin, Plus, RotateCcw, Shuffle, Skull, Target, Trash2, Type } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import type { AnnouncementEmbed, Channel } from '@/lib/types'
import { useMe } from '@/hooks/use-me'
import { Page, Section, EmptyState, Pill, GuildIcon } from '@/components/app/ui'
import { ChannelSelect } from '@/components/app/pickers'
import { SeeAlso, useConfirm } from '@/components/app/confirm'
import { Textarea } from '@/components/ui/textarea'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { MarkdownTextarea } from '@/components/app/markdown-toolbar'
import { EMPTY_EMBED, EmbedFields, cleanEmbed } from '@/features/announcements/embed-editor'
import { DuplicateButton } from '@/components/app/duplicate-button'

// Selects fill their column and cut a long channel or role name instead of widening the page
const FILL = 'min-w-0 [&>[data-slot=select-trigger]]:w-full [&>[data-slot=select-trigger]]:min-w-0 [&_[data-slot=select-value]]:!block [&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:truncate'

export const Route = createFileRoute('/_authenticated/channel-features')({
  component: ChannelFeaturesPage,
})

type Kind = 'counting' | 'oneword' | 'wordchain' | 'guess' | 'hangman' | 'scramble' | 'quiz' | 'drop' | 'sticky' | 'autopublish' | 'mediaonly'
type Config = Record<string, unknown> & { payload?: { content: string; embed: AnnouncementEmbed } }
type Feature = { channelId: string; guildId: string; kind: Kind; config: Config; state: Record<string, unknown> }
type Banned = { common: boolean; words: string[] }
type GuildData = { id: string; name: string; icon: string | null; channels: Channel[]; features: Feature[]; banned: Banned }
type Payload = { kinds: Record<Kind, string>; commonWords: string[]; guilds: GuildData[] }

const KIND_INFO: Record<Kind, { icon: React.ElementType; hint: string }> = {
  counting: { icon: Hash, hint: 'Chacun écrit le nombre suivant, à tour de rôle. Une erreur remet le compteur à zéro.' },
  oneword: { icon: Type, hint: 'Chacun ajoute un seul mot pour écrire une phrase ensemble. Un point la termine et le bot la publie.' },
  sticky: { icon: Pin, hint: 'Un message qui revient toujours en bas du salon, quelques secondes après les autres.' },
  autopublish: { icon: Megaphone, hint: 'Salon d’annonces : chaque message est publié automatiquement vers les serveurs abonnés.' },
  mediaonly: { icon: Image, hint: 'Seuls les messages avec image, vidéo ou lien restent. Le texte seul est supprimé (sauf staff).' },
  wordchain: { icon: Link2, hint: 'Chaque mot commence par la dernière lettre du précédent, sans jamais répéter un mot.' },
  guess: { icon: Target, hint: 'Le bot pense à un nombre : les flèches guident jusqu’à la bonne réponse.' },
  hangman: { icon: Skull, hint: 'Le pendu à plusieurs : une lettre par message, ou le mot entier.' },
  scramble: { icon: Shuffle, hint: 'Des lettres mélangées : le premier qui retrouve le mot gagne.' },
  quiz: { icon: CircleHelp, hint: 'Le bot pose une question, la première bonne réponse rapporte des points.' },
  drop: { icon: Package, hint: 'Un colis tombe de temps en temps dans un salon de discussion. Le premier qui écrit son code le ramasse.' },
}
const GROUPS: { title: string; kinds: Kind[] }[] = [
  { title: 'Jeux', kinds: ['counting', 'oneword', 'wordchain', 'guess', 'hangman', 'scramble', 'quiz', 'drop'] },
  { title: 'Règles de salon', kinds: ['sticky', 'autopublish', 'mediaonly'] },
]
const DEFAULTS: Record<Kind, Config> = {
  counting: { resetOnFail: true, deleteOthers: true },
  oneword: { minWords: 3, maxLength: 30 },
  wordchain: { minLength: 3, resetOnFail: false },
  guess: { max: 1000, points: 10 },
  hangman: { points: 10, words: '', onlyOwn: false },
  scramble: { points: 10, words: '', onlyOwn: false },
  quiz: { points: 10, minutes: 10, questions: '', onlyOwn: false },
  drop: { minMinutes: 30, maxMinutes: 120, points: 10 },
  sticky: { delaySeconds: 8, payload: { content: '', embed: { ...EMPTY_EMBED, color: '#ff9628' } } },
  autopublish: {},
  mediaonly: { allowLinks: true, notice: true },
}
// Same rules as the bot: what it will keep of what is typed
const validWords = (text: string) => new Set(text.split(/[\n,;]+/).map((w) => w.trim().toLowerCase().replaceAll('œ', 'oe').replaceAll('æ', 'ae').normalize('NFD').replace(/\p{M}/gu, '')).filter((w) => /^[a-z]{4,20}$/.test(w))).size
const validQuestions = (text: string) => text.split('\n').filter((line) => { const cut = line.indexOf('|'); return cut > 0 && line.slice(0, cut).trim() && /[\p{L}\p{N}]/u.test(line.slice(cut + 1)) }).length
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('fr-FR')} ${n > 1 ? many : one}`

function ChannelFeaturesPage() {
  const { can } = useMe()
  const manage = can('channelfeatures.manage')
  const { data, isLoading } = useQuery({ queryKey: ['channel-features'], queryFn: () => api<Payload>('/channel-features'), refetchInterval: 15_000 })
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ kind: Kind; feature?: Feature } | null>(null)
  const guild = data?.guilds.find((g) => g.id === selected) ?? data?.guilds[0]

  return (
    <Page title='Salons automatiques et mini-jeux' description='Des salons qui ont un jeu ou une règle : compteur, quiz, pendu, colis surprise, message toujours en bas, images uniquement.'>
      <SeeAlso links={[{ to: '/leaderboards', label: 'Classements et concours' }]}>Les points gagnés aux jeux comptent dans les classements, et chaque membre voit les siens avec /jeux.</SeeAlso>
      {isLoading && <Skeleton className='h-96 w-full' />}
      {data && guild && (
        <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
          {data.guilds.length > 1 && (
            <nav aria-label='Serveurs' className='flex gap-2 overflow-x-auto pb-1'>
              {data.guilds.map((g) => (
                <button key={g.id} type='button' onClick={() => setSelected(g.id)} aria-current={g.id === guild.id ? 'page' : undefined} className='flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors hover:bg-accent aria-[current=page]:border-primary aria-[current=page]:bg-primary/10'>
                  <GuildIcon src={g.icon} name={g.name} className='size-5' />{g.name}{g.features.length > 0 && <span className='text-xs text-muted-foreground'>{g.features.length}</span>}
                </button>
              ))}
            </nav>
          )}

          {manage && GROUPS.map((group) => (
            <div key={group.title} className='grid grid-cols-[minmax(0,1fr)] gap-3'>
              <h2 className='flex items-center gap-2.5 text-base font-semibold'><span aria-hidden className='slash' />{group.title}</h2>
              <div className='stagger grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 xl:grid-cols-4'>
                {group.kinds.map((kind) => {
                  const Icon = KIND_INFO[kind].icon
                  return (
                    <button key={kind} type='button' onClick={() => setEditing({ kind })} className='lift grid content-start gap-1.5 rounded-lg border bg-card p-3 text-start transition-colors hover:border-primary/60 focus-visible:border-primary focus-visible:outline-none'>
                      <span className='flex items-center gap-2 font-medium'><Icon className='size-4 text-primary' />{data.kinds[kind]}</span>
                      <span className='text-xs text-muted-foreground'>{KIND_INFO[kind].hint}</span>
                      <span className='mt-1 inline-flex items-center gap-1 text-xs text-primary'><Plus className='size-3' />Ajouter un salon</span>
                    </button>
                  )
                })}
              </div>
            </div>
          ))}

          <Section title={`Salons configurés sur ${guild.name}`}>
            {!guild.features.length ? <EmptyState title='Aucun salon automatique' icon={Hash}>Choisis un type ci-dessus pour l’appliquer à un salon.</EmptyState> : (
              <ul className='divide-y'>
                {guild.features.map((f) => <FeatureRow key={`${f.channelId}-${f.kind}`} feature={f} guild={guild} label={data.kinds[f.kind]} manage={manage} onEdit={() => setEditing({ kind: f.kind, feature: f })} onDuplicate={() => setEditing({ kind: f.kind, feature: { ...structuredClone(f), channelId: '' } })} />)}
              </ul>
            )}
          </Section>
          <BannedWords key={guild.id} guild={guild} commonWords={data.commonWords} manage={manage} />
          {editing && <FeatureDialog key={`${editing.kind}-${editing.feature?.channelId ?? 'new'}`} guild={guild} kind={editing.kind} label={data.kinds[editing.kind]} feature={editing.feature} onClose={() => setEditing(null)} />}
        </div>
      )}
    </Page>
  )
}

function BannedWords({ guild, commonWords, manage }: { guild: GuildData; commonWords: string[]; manage: boolean }) {
  const qc = useQueryClient()
  const [words, setWords] = useState(() => guild.banned.words.join('\n'))
  const [common, setCommon] = useState(guild.banned.common)
  const changed = common !== guild.banned.common || words.trim() !== guild.banned.words.join('\n')
  const save = useMutation({
    mutationFn: () => api<Banned>(`/channel-features/words/${guild.id}`, { method: 'PUT', body: { words, common } }),
    onSuccess: (saved) => { toast.success('Mots interdits enregistrés'); setWords(saved.words.join('\n')); setCommon(saved.common); qc.invalidateQueries({ queryKey: ['channel-features'] }) },
  })
  return (
    <Section title={`Mots interdits dans les jeux de ${guild.name}`}>
      <div className='grid grid-cols-[minmax(0,1fr)] gap-4 p-4'>
        <p className='text-sm text-muted-foreground'>Un message qui contient un de ces mots est supprimé et ne compte pas, sans casser la série. Valable dans tous les salons de jeu de ce serveur, sauf ceux du colis surprise.</p>
        <label className='flex items-center gap-2 text-sm'><Switch checked={common} disabled={!manage} onCheckedChange={setCommon} /> Interdire les insultes courantes</label>
        <details className='text-xs text-muted-foreground'>
          <summary className='cursor-pointer'>Voir les {commonWords.length} insultes de la liste</summary>
          <p className='mt-1.5'>{commonWords.join(', ')}</p>
        </details>
        <div className='grid gap-1.5'>
          <Label htmlFor='banned-words'>Tes mots interdits</Label>
          <Textarea id='banned-words' rows={4} maxLength={20_000} disabled={!manage} value={words} onChange={(e) => setWords(e.target.value)} placeholder={'un mot ou une expression par ligne'} />
          <p className='text-xs text-muted-foreground'>Un par ligne ou séparés par des virgules, 500 au plus. Majuscules, accents, pluriel en « s » et lettres remplacées par des chiffres sont reconnus.</p>
        </div>
        {manage && <Button className='justify-self-start' loading={save.isPending} disabled={!changed} onClick={() => save.mutate()}>Enregistrer</Button>}
      </div>
    </Section>
  )
}

function FeatureRow({ feature: f, guild, label, manage, onEdit, onDuplicate }: { feature: Feature; guild: GuildData; label: string; manage: boolean; onEdit: () => void; onDuplicate: () => void }) {
  const qc = useQueryClient()
  const [removing, setRemoving] = useState(false)
  const [count, setCount] = useState('')
  const refresh = () => qc.invalidateQueries({ queryKey: ['channel-features'] })
  const remove = useMutation({ mutationFn: () => api(`/channel-features/${f.channelId}/${f.kind}`, { method: 'DELETE' }), onSuccess: () => { toast.success('Réglage retiré'); setRemoving(false); refresh() } })
  const { confirm, dialog } = useConfirm()
  const setCountM = useMutation({ mutationFn: (value: number) => api(`/channel-features/${f.channelId}/count`, { method: 'POST', body: { count: value } }), onSuccess: () => { toast.success('Compteur modifié'); setCount(''); refresh() } })
  const Icon = KIND_INFO[f.kind].icon
  const channel = guild.channels.find((c) => c.id === f.channelId)
  const s = f.state as {
    count?: number; best?: number; fails?: number; words?: string[]; sentences?: number
    last?: string | null; length?: number; tries?: number; rounds?: number; found?: string[]; wrong?: string[]; mixed?: string; question?: string
    parcel?: { until: number } | null
  }
  const isGame = GROUPS[0].kinds.includes(f.kind)

  return (
    <li className='flex flex-wrap items-center gap-3 px-4 py-3'>
      <span className='grid size-9 shrink-0 place-items-center rounded-md bg-primary/10 text-primary'><Icon className='size-4' /></span>
      <div className='min-w-0 flex-1 basis-60'>
        <div className='flex flex-wrap items-center gap-2'><span className='font-medium'>#{channel?.name ?? 'salon supprimé'}</span><Pill tone='accent'>{label}</Pill></div>
        <div className='text-xs text-muted-foreground [overflow-wrap:anywhere]'>
          {f.kind === 'counting' && <>Compteur à <strong className='text-foreground'>{s.count ?? 0}</strong> · record {s.best ?? 0} · {s.fails ?? 0} série{(s.fails ?? 0) > 1 ? 's' : ''} cassée{(s.fails ?? 0) > 1 ? 's' : ''}</>}
          {f.kind === 'oneword' && <>{s.sentences ?? 0} phrase{(s.sentences ?? 0) > 1 ? 's' : ''} écrite{(s.sentences ?? 0) > 1 ? 's' : ''}{s.words?.length ? <> · en cours : « {s.words.join(' ')} … »</> : null}</>}
          {f.kind === 'wordchain' && <>{s.last ? `Dernier mot « ${s.last} »` : 'Pas encore commencé'} · chaîne de {s.length ?? 0} · record {s.best ?? 0}</>}
          {f.kind === 'guess' && <>Nombre entre 1 et {Number(f.config.max).toLocaleString('fr-FR')} · {plural(s.tries ?? 0, 'essai')} en cours · {plural(s.rounds ?? 0, 'partie gagnée', 'parties gagnées')}</>}
          {f.kind === 'hangman' && <>{plural(s.rounds ?? 0, 'mot trouvé', 'mots trouvés')} · en cours : {plural(s.found?.length ?? 0, 'bonne lettre', 'bonnes lettres')}, {plural(s.wrong?.length ?? 0, 'erreur')} sur 8</>}
          {f.kind === 'scramble' && <>{plural(s.rounds ?? 0, 'mot trouvé', 'mots trouvés')}{s.mixed ? ` · en cours : ${s.mixed.toUpperCase()}` : ''}</>}
          {f.kind === 'quiz' && <>{plural(s.rounds ?? 0, 'bonne réponse', 'bonnes réponses')}{s.question ? ` · en cours : ${s.question}` : ''}</>}
          {f.kind === 'drop' && <>{plural(s.rounds ?? 0, 'colis ramassé', 'colis ramassés')} · {s.parcel ? 'un colis attend' : `un toutes les ${String(f.config.minMinutes)} à ${String(f.config.maxMinutes)} min`}</>}
          {f.kind === 'sticky' && <>Revient après {String(f.config.delaySeconds)} s : {f.config.payload?.content || f.config.payload?.embed.title || 'embed'}</>}
          {f.kind === 'autopublish' && <>{f.config.onlyBots ? 'Messages des bots seulement' : 'Tous les messages'}</>}
          {f.kind === 'mediaonly' && <>{f.config.allowLinks ? 'Images, vidéos et liens' : 'Images et vidéos'}{f.config.notice ? ' · avertit l’auteur' : ''}</>}
        </div>
      </div>
      {manage && (
        <div className='flex flex-wrap items-center gap-1'>
          {f.kind === 'counting' && (
            <form className='flex items-center gap-1' onSubmit={async (e) => {
              e.preventDefault()
              if (count === '') return
              if (await confirm({ title: `Remettre le compteur à ${count} ?`, desc: `Le prochain nombre attendu dans ce salon sera ${Number(count) + 1}. Le compte actuel est perdu.`, confirmText: 'Remettre le compteur', destructive: true })) setCountM.mutate(Number(count))
            }}>
              <Input type='number' min={0} value={count} onChange={(e) => setCount(e.target.value)} placeholder='Remettre à…' aria-label='Remettre le compteur à' className='h-8 w-36' />
              <Button size='icon' variant='ghost' type='submit' aria-label='Remettre le compteur' disabled={count === '' || setCountM.isPending}><RotateCcw /></Button>
              {dialog}
            </form>
          )}
          <Button size='icon' variant='ghost' aria-label={`Modifier ${label}`} onClick={onEdit}><Pencil /></Button>
          {f.kind !== 'counting' && f.kind !== 'oneword' && <DuplicateButton name={`${label} vers un autre salon`} onClick={onDuplicate} />}
          <Button size='icon' variant='danger-ghost' aria-label={`Retirer ${label}`} onClick={() => setRemoving(true)}><Trash2 /></Button>
        </div>
      )}
      <ConfirmDialog open={removing} onOpenChange={setRemoving} title={`Retirer « ${label} » de #${channel?.name ?? ''} ?`} desc={f.kind === 'sticky' ? 'Le message en bas du salon est supprimé.' : isGame ? 'Le jeu s’arrête, la partie en cours est perdue. Les points déjà gagnés restent.' : 'Le salon redevient normal.'} confirmText='Retirer' destructive isLoading={remove.isPending} handleConfirm={() => remove.mutate()} />
    </li>
  )
}

function FeatureDialog({ guild, kind, label, feature, onClose }: { guild: GuildData; kind: Kind; label: string; feature?: Feature; onClose: () => void }) {
  const qc = useQueryClient()
  // A duplicated feature comes without channel: the same settings go to another one
  const [channelId, setChannelId] = useState<string | null>(feature?.channelId || null)
  const [c, setC] = useState<Config>(() => feature?.config ?? structuredClone(DEFAULTS[kind]))
  const set = (patch: Config) => setC((prev) => ({ ...prev, ...patch }))
  const channels = kind === 'autopublish' ? guild.channels.filter((ch) => ch.announcement) : guild.channels
  const save = useMutation({
    mutationFn: () => api('/channel-features', {
      method: 'PUT',
      body: { guildId: guild.id, channelId, kind, config: kind === 'sticky' && c.payload ? { ...c, payload: { content: c.payload.content, embed: cleanEmbed(c.payload.embed) } } : c },
    }),
    onSuccess: () => { toast.success(`${label} : enregistré`); qc.invalidateQueries({ queryKey: ['channel-features'] }); onClose() },
  })
  const toggle = (key: string, text: string) => <label className='flex items-center gap-2 text-sm'><Switch checked={Boolean(c[key])} onCheckedChange={(v) => set({ [key]: v })} /> {text}</label>
  const number = (key: string, text: string, min: number, max: number) => (
    <div className='grid gap-1.5'><Label htmlFor={`f-${key}`}>{text}</Label><Input id={`f-${key}`} type='number' min={min} max={max} value={Number(c[key] ?? min)} onChange={(e) => set({ [key]: Number(e.target.value) })} /></div>
  )

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className='max-h-[90vh] overflow-y-auto sm:max-w-2xl'>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{KIND_INFO[kind].hint}</DialogDescription>
        </DialogHeader>
        <div className='grid gap-4'>
          <div className={`grid gap-1.5 ${FILL}`}>
            <Label>Salon</Label>
            {feature ? <p className='text-sm'>#{guild.channels.find((ch) => ch.id === feature.channelId)?.name}</p> : <ChannelSelect channels={channels} value={channelId} onChange={setChannelId} label='Salon' noneLabel='Choisir un salon' />}
            {kind === 'autopublish' && !channels.length && <p className='text-xs text-warning'>Aucun salon d’annonces sur ce serveur (Paramètres du serveur, Communauté).</p>}
          </div>
          {kind === 'counting' && <>{toggle('resetOnFail', 'Une erreur remet le compteur à zéro (sinon le mauvais nombre est juste supprimé)')}{toggle('allowTwice', 'Autoriser la même personne deux fois de suite')}{toggle('deleteOthers', 'Supprimer les messages qui ne sont pas des nombres')}</>}
          {kind === 'oneword' && <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>{number('minWords', 'Mots minimum par phrase', 1, 50)}{number('maxLength', 'Longueur max d’un mot', 5, 50)}<div className='sm:col-span-2'>{toggle('allowTwice', 'Autoriser la même personne deux fois de suite')}</div></div>}
          {kind === 'autopublish' && toggle('onlyBots', 'Seulement les messages des bots (flux, alertes)')}
          {kind === 'mediaonly' && <>{toggle('allowLinks', 'Autoriser aussi les liens (YouTube, Imgur…)')}{toggle('notice', 'Prévenir la personne quand son message est supprimé')}</>}
          {kind === 'wordchain' && <>{number('minLength', 'Lettres minimum par mot', 2, 10)}{toggle('resetOnFail', 'Une erreur casse la chaîne (sinon le mauvais mot est juste supprimé)')}</>}
          {kind === 'guess' && <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>{number('max', 'Plus grand nombre possible', 10, 1_000_000)}{number('points', 'Points au gagnant', 1, 100)}</div>}
          {(kind === 'hangman' || kind === 'scramble') && (
            <>
              {number('points', 'Points au gagnant', 1, 100)}
              <div className='grid gap-1.5'>
                <Label htmlFor='f-words'>Tes mots (facultatif)</Label>
                <Textarea id='f-words' rows={4} value={String(c.words ?? '')} onChange={(e) => set({ words: e.target.value })} placeholder={'commissariat, depanneuse\nbijouterie'} />
                <p className='text-xs text-muted-foreground'>De 4 à 20 lettres, séparés par des virgules ou des retours à la ligne. {plural(validWords(String(c.words ?? '')), 'mot valide', 'mots valides')}.</p>
              </div>
              {toggle('onlyOwn', 'Utiliser seulement tes mots (sinon ils s’ajoutent à ceux du bot)')}
            </>
          )}
          {kind === 'quiz' && (
            <>
              <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>{number('points', 'Points par bonne réponse', 1, 100)}{number('minutes', 'Minutes avant de donner la réponse', 1, 1440)}</div>
              <div className='grid gap-1.5'>
                <Label htmlFor='f-questions'>Tes questions (facultatif)</Label>
                <Textarea id='f-questions' rows={6} maxLength={40_000} value={String(c.questions ?? '')} onChange={(e) => set({ questions: e.target.value })} placeholder={'Qui dirige la ville ? | le maire ; maire\nQuel numéro appelle la police ? | 17'} />
                <p className='text-xs text-muted-foreground'>Une par ligne : question | réponse ; autre réponse. {plural(validQuestions(String(c.questions ?? '')), 'question valide', 'questions valides')}.</p>
              </div>
              {toggle('onlyOwn', 'Poser seulement tes questions (sinon elles s’ajoutent à celles du bot)')}
            </>
          )}
          {kind === 'drop' && (
            <>
              <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-3'>{number('minMinutes', 'Attente minimum (min)', 5, 1440)}{number('maxMinutes', 'Attente maximum (min)', 5, 2880)}{number('points', 'Points du colis', 1, 100)}</div>
              <p className='text-xs text-muted-foreground'>Colis rare : 3 fois les points, légendaire : 10 fois. Il ne tombe que si quelqu’un parle et peut s’ajouter à un salon qui a déjà une règle.</p>
            </>
          )}
          {kind === 'sticky' && c.payload && (
            <>
              {number('delaySeconds', 'Revient en bas après (secondes de calme)', 3, 300)}
              <div className='grid gap-1.5'><Label htmlFor='sticky-content'>Texte</Label><MarkdownTextarea id='sticky-content' rows={2} maxLength={2000} value={c.payload.content} onChange={(e) => set({ payload: { ...c.payload!, content: e.target.value } })} /></div>
              <label className='flex items-center gap-2 text-sm'><Switch checked={c.payload.embed.enabled} onCheckedChange={(enabled) => set({ payload: { ...c.payload!, embed: { ...c.payload!.embed, enabled } } })} /> Avec un embed</label>
              {c.payload.embed.enabled && <EmbedFields embed={c.payload.embed} idPrefix='sticky' onChange={(patch) => set({ payload: { ...c.payload!, embed: { ...c.payload!.embed, ...patch } } })} />}
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant='outline' onClick={onClose}>Annuler</Button>
          <Button loading={save.isPending} disabled={!channelId} onClick={() => save.mutate()}>Enregistrer</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
