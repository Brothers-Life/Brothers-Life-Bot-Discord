import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Eye, Flag, Plus, RefreshCw, RotateCcw, Save, Trash2, Trophy, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import type { Channel, Role } from '@/lib/types'
import { dateTime } from '@/lib/format'
import { useMe } from '@/hooks/use-me'
import { Page, Section, EmptyState, GuildIcon, Notice, Pill, UserAvatar } from '@/components/app/ui'
import { ChannelSelect, RolesPicker } from '@/components/app/pickers'
import { ColorPicker } from '@/components/app/color-picker'
import { SaveBar, SeeAlso, useConfirm, useDiscardGuard } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'

// Selects fill their column and cut a long channel or role name instead of widening the page
const FILL = 'min-w-0 [&>[data-slot=select-trigger]]:w-full [&>[data-slot=select-trigger]]:min-w-0 [&_[data-slot=select-value]]:!block [&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:truncate'

export const Route = createFileRoute('/_authenticated/leaderboards')({
  component: LeaderboardsPage,
})

type Who = 'players' | 'gangs' | 'jobs'
type Cycle = 'day' | 'week' | 'month' | 'all' | 'custom' | 'once'
type Unit = 'hours' | 'days' | 'weeks'
type Metric = { key: string; label: string; unit: string; group: string; how: string; best: boolean; money: boolean; who: Who[]; empty?: Who[] }
type Chosen = { key: string; weight: number }
type Config = {
  who: Who; metrics: Chosen[]; cycle: Cycle; startsAt: number | null; endsAt: number | null; winners: number; scope: 'guild' | 'network'
  sectors?: string[]; companies?: string[]
  reset: { hour: number; minute: number; weekday: number; monthday: number }; every: { n: number; unit: Unit }; untilAt: number | null; settleMinutes: number
  description: string; prize: string; color: string; image: boolean; topN: number; minScore: number; membersOnly: boolean; excludedRoleIds: string[]
  refreshMinutes: number; announceChannelId: string | null; announceResults: boolean; pingWinners: boolean
  overtake: { enabled: boolean; ping: boolean; waitMinutes: number }; lastCallHours: number
  rewards: { place: number; roleId: string }[]; tiers: { score: number; roleId: string }[]; tiersTemporary: boolean
}
type Board = {
  id: number; guildId: string; name: string; enabled: boolean; channelId: string | null; error: string | null; updatedAt: number
  rhythm?: string; unit: string; config: Config; round: { startsAt: number; endsAt: number | null } | null
}
type Draft = { id?: number; name: string; enabled: boolean; channelId: string | null; config: Config }
type GuildData = { id: string; name: string; isMain: boolean; channels: Channel[]; roles: Role[] }
type Company = { key: string; name: string; sector: string }
type Meta = { guilds: GuildData[]; metrics: Metric[]; cycles: Record<Cycle, string>; companies?: Company[]; sectors?: { key: string; label: string }[] }
type Entry = { key: string; name: string | null; avatar: string | null; value: number; rank: number }
type Preview = { cycle: Cycle; unit: string; total: number; entries: Entry[] }
type Standings = {
  unit: string; total: number; entries: Entry[]
  history: { startsAt: number; endsAt: number | null; endedAt: number; results: Omit<Entry, 'avatar'>[] }[]
}

const WHO: Record<Who, string> = { players: 'Les joueurs', gangs: 'Les groupes', jobs: 'Les entreprises' }
const MAX_METRICS = 10
const WEEKDAYS: [number, string][] = [[1, 'Lundi'], [2, 'Mardi'], [3, 'Mercredi'], [4, 'Jeudi'], [5, 'Vendredi'], [6, 'Samedi'], [0, 'Dimanche']]
const LONGEST: Record<Unit, number> = { hours: 720, days: 365, weeks: 52 }
const isGame = (key: string) => /^(game\.|company\.|score:|stat:)/.test(key)

// datetime-local value <-> timestamp
const toInput = (at: number) => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
const fromInput = (v: string) => (v ? new Date(v).getTime() : null)

const score = (value: number, unit: string) => `${value.toLocaleString('fr-FR', { maximumFractionDigits: 2 })}${unit ? ` ${unit}` : ''}`

const DEFAULT_CONFIG: Config = {
  who: 'players', metrics: [], cycle: 'week', startsAt: null, endsAt: null, winners: 3, scope: 'guild', sectors: [], companies: [], description: '', prize: '', color: '#ff9628', image: true,
  topN: 10, minScore: 0, membersOnly: true, excludedRoleIds: [], refreshMinutes: 10, announceChannelId: null, announceResults: true, pingWinners: true,
  reset: { hour: 6, minute: 0, weekday: 1, monthday: 1 }, every: { n: 3, unit: 'days' }, untilAt: null, settleMinutes: 10, overtake: { enabled: false, ping: false, waitMinutes: 20 }, lastCallHours: 0, rewards: [], tiers: [], tiersTemporary: true,
}
const newDraft = (): Draft => ({ name: '', enabled: true, channelId: null, config: structuredClone(DEFAULT_CONFIG) })

type Model = { name: string; cycle: Cycle; description: string; metrics: Chosen[]; who?: Who; sectors?: string[] }
// Only the models whose figures exist on this network. Those of the game are found by their name.
function models(catalog: Metric[]): Model[] {
  const has = (key: string) => catalog.some((m) => m.key === key && m.who.includes('players'))
  const fishing = catalog
    .filter((m) => m.key.startsWith('stat:') && m.who.includes('players') && /p[eê]ch|poisson/i.test(`${m.group} ${m.label}`))
    .sort((a, b) => Number(a.best) - Number(b.best) || Number(/poisson/i.test(b.label)) - Number(/poisson/i.test(a.label)))[0]
  const list: Model[] = [
    { name: 'Rois du vocal de la semaine', cycle: 'week', description: 'Le temps passé en vocal cette semaine.', metrics: [{ key: 'discord.voice', weight: 1 }] },
    { name: 'Plus gros joueurs du mois', cycle: 'month', description: 'Le temps de jeu en ville ce mois-ci.', metrics: [{ key: 'game.playtime', weight: 1 }] },
    { name: 'Meilleur pêcheur', cycle: 'week', description: 'Qui remplit le plus son seau cette semaine ?', metrics: fishing ? [{ key: fishing.key, weight: 1 }] : [] },
    { name: 'As des mini-jeux', cycle: 'week', description: 'Les points gagnés dans les salons de jeux.', metrics: [{ key: 'discord.games', weight: 1 }] },
    {
      name: 'Membre le plus complet', cycle: 'month', description: 'Messages, vocal, régularité et mini-jeux réunis.',
      metrics: [{ key: 'discord.messages', weight: 0.1 }, { key: 'discord.voice', weight: 5 }, { key: 'discord.days', weight: 10 }, { key: 'discord.games', weight: 1 }],
    },
  ]
  return list.filter((model) => model.metrics.length && model.metrics.every((m) => has(m.key)))
}

// Contests between companies. Only those the game already counts for at least one company
const COMPANY_MODELS: (Omit<Model, 'cycle' | 'who'>)[] = [
  { name: 'Entreprise n° 1 toutes catégories', description: 'Heures de service, ventes et production réunies : quelle équipe domine la ville ?', metrics: [{ key: 'company.duty', weight: 10 }, { key: 'company.sales', weight: 2 }, { key: 'stat:crafts', weight: 0.01 }, { key: 'stat:harvest', weight: 0.01 }] },
  { name: 'Entreprise la plus en service', description: 'Les heures de service de toute l’équipe, additionnées.', metrics: [{ key: 'company.duty', weight: 1 }] },
  { name: 'Meilleure entreprise de farm', description: 'Quelle entreprise de récolte ramasse le plus ?', metrics: [{ key: 'stat:harvest', weight: 1 }], sectors: ['farm'] },
  { name: 'Plus gros vendeur de récoltes', description: 'Le chiffre d’affaires des entreprises de récolte.', metrics: [{ key: 'stat:farm_revenue', weight: 1 }], sectors: ['farm'] },
  { name: 'Meilleur garage', description: 'Le plus de véhicules réparés.', metrics: [{ key: 'stat:repairs', weight: 1 }], sectors: ['mechanic'] },
  { name: 'Meilleur restaurant', description: 'Le chiffre d’affaires des restaurants.', metrics: [{ key: 'stat:store_revenue', weight: 1 }], sectors: ['restaurant'] },
  { name: 'Meilleure supérette', description: 'Le chiffre d’affaires des supérettes.', metrics: [{ key: 'stat:store_revenue', weight: 1 }], sectors: ['store'] },
  { name: 'Meilleure boîte de nuit', description: 'Entrées, boissons et tables : quelle boîte fait le plus de recettes ?', metrics: [{ key: 'stat:club_revenue', weight: 1 }], sectors: ['nightclub'] },
  { name: 'Plus grosse production', description: 'Le plus d’objets fabriqués.', metrics: [{ key: 'stat:crafts', weight: 1 }] },
  { name: 'Le plus de ventes', description: 'Le nombre de ventes et de prestations encaissées.', metrics: [{ key: 'company.sales', weight: 1 }] },
  { name: 'Plus gros encaissement', description: 'L’argent encaissé par chaque entreprise.', metrics: [{ key: 'company.cash', weight: 1 }] },
  { name: 'Équipe la plus présente', description: 'Le temps passé en ville par toute l’équipe.', metrics: [{ key: 'stat:playtime', weight: 1 }] },
]
function companyModels(meta: Meta): Omit<Model, 'cycle'>[] {
  const has = (key: string) => meta.metrics.some((m) => m.key === key && m.who.includes('jobs') && !m.empty?.includes('jobs'))
  const kinds = new Set(meta.sectors?.map((s) => s.key))
  return COMPANY_MODELS.map((m) => ({ ...m, who: 'jobs' as const, metrics: m.metrics.filter((x) => has(x.key)) }))
    .filter((m) => m.metrics.length && (!m.sectors || m.sectors.some((s) => kinds.has(s))))
}
const configOf = (model: Model): Config => ({
  ...structuredClone(DEFAULT_CONFIG), cycle: model.cycle, description: model.description, metrics: model.metrics.map((m) => ({ ...m })), who: model.who ?? 'players', sectors: model.sectors ?? [],
})

function LeaderboardsPage() {
  const { data, isLoading } = useQuery({ queryKey: ['leaderboards'], queryFn: () => api<Meta>('/leaderboards') })
  const [selected, setSelected] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const { guard, dialog } = useDiscardGuard(dirty)
  const guild = data?.guilds.find((g) => g.id === selected) ?? data?.guilds.find((g) => g.isMain) ?? data?.guilds[0]
  return (
    <Page title='Classements et concours' description='Des classements qui se mettent à jour tout seuls sur Discord, avec gagnants, rôles et lots.'>
      <SeeAlso links={[{ to: '/channel-features', label: 'Salons automatiques et mini-jeux', hint: 'leurs points comptent ici' }]}>Par défaut, tout repart de zéro à 6 h du matin (heure de Paris), comme en jeu : jour, heure et durée se changent dans chaque classement.</SeeAlso>
      {isLoading && <Skeleton className='h-96 w-full' />}
      {data && !guild && <EmptyState title='Aucun serveur' icon={Trophy}>Le bot n’est présent sur aucun serveur actif du réseau.</EmptyState>}
      {data && guild && (
        <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
          {data.guilds.length > 1 && (
            <nav aria-label='Serveurs' className='flex gap-2 overflow-x-auto pb-1'>
              {data.guilds.map((g) => (
                <button key={g.id} type='button' onClick={() => { if (g.id !== guild.id) void guard(() => { setDirty(false); setSelected(g.id) }) }} aria-current={g.id === guild.id ? 'page' : undefined} className='flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors hover:bg-accent aria-[current=page]:border-primary aria-[current=page]:bg-primary/10'>
                  <GuildIcon name={g.name} className='size-5' />{g.name}
                </button>
              ))}
            </nav>
          )}
          <Boards key={guild.id} guild={guild} meta={data} dirty={dirty} onDirty={setDirty} />
        </div>
      )}
      {dialog}
    </Page>
  )
}

function Boards({ guild, meta, dirty, onDirty }: { guild: GuildData; meta: Meta; dirty: boolean; onDirty: (dirty: boolean) => void }) {
  const { can } = useMe()
  const manage = can('leaderboards.manage')
  const { data } = useQuery({ queryKey: ['leaderboards', 'boards', guild.id], queryFn: () => api<{ boards: Board[] }>(`/leaderboards/${guild.id}`), refetchInterval: 60_000 })
  const [open, setOpen] = useState<number | 'new' | null>(null)
  // What a new ranking starts from: empty, or a copy of another one
  const [seed, setSeed] = useState<{ n: number; draft: Draft }>(() => ({ n: 0, draft: newDraft() }))
  const [now] = useState(() => Date.now())
  const [pack, setPack] = useState(false)
  const { guard, dialog } = useDiscardGuard(dirty)
  if (!data) return <Skeleton className='h-72 w-full' />
  const current = typeof open === 'number' ? data.boards.find((b) => b.id === open) : undefined
  const select = (id: number) => { if (id !== open) void guard(() => { onDirty(false); setOpen(id) }) }
  const create = (draft: Draft) => void guard(() => { onDirty(false); setSeed((s) => ({ n: s.n + 1, draft })); setOpen('new') })
  const channelName = (id: string | null) => guild.channels.find((c) => c.id === id)?.name ?? 'salon supprimé'
  const status = (b: Board) => {
    if (b.error) return <Pill tone='danger'>Erreur</Pill>
    if (!b.enabled) return <Pill>Hors ligne</Pill>
    if (b.config.cycle === 'once' && !b.round) return (b.config.endsAt ?? 0) <= now || (b.config.startsAt ?? 0) <= now ? <Pill>Terminé</Pill> : <Pill tone='info'>À venir</Pill>
    if (!b.round && b.config.cycle === 'custom' && (b.config.startsAt ?? 0) > now) return <Pill tone='info'>À venir</Pill>
    if (!b.round && b.config.untilAt) return <Pill>Terminé</Pill>
    return <Pill tone='success'>En ligne</Pill>
  }
  const duplicate = (b: Board) => {
    const config = structuredClone(b.config)
    // A contest already over gets new dates
    if (config.cycle === 'once' && (config.endsAt ?? 0) <= now) Object.assign(config, { startsAt: null, endsAt: null })
    if (config.cycle === 'custom') config.startsAt = null
    if (config.untilAt && config.untilAt <= now) config.untilAt = null
    create({ name: `${b.name} (copie)`.slice(0, 80), enabled: b.enabled, channelId: b.channelId, config })
  }
  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[18rem_minmax(0,1fr)] lg:items-start'>
      {manage && companyModels(meta).length > 0 && (
        <div className='flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 lg:col-span-2'>
          <div className='min-w-0 flex-1 basis-60'><p className='font-medium'>Concours entre entreprises</p><p className='text-sm text-muted-foreground'>Heures de service, farm, ventes, réparations… Lance-en plusieurs d’un coup.</p></div>
          <Button onClick={() => void guard(() => { onDirty(false); setOpen(null); setPack(true) })}><Trophy /> Lancer des concours</Button>
        </div>
      )}
      <Section title='Classements' actions={manage && <Button size='sm' onClick={() => create(newDraft())}><Plus /> Nouveau</Button>}>
        {!data.boards.length ? <EmptyState title='Aucun classement' icon={Trophy}>Crée le premier classement de {guild.name}.</EmptyState> : (
          <ul className='divide-y'>
            {data.boards.map((b) => (
              <li key={b.id}>
                <button type='button' onClick={() => select(b.id)} aria-current={open === b.id ? 'page' : undefined} className='grid w-full grid-cols-[minmax(0,1fr)] gap-1 px-4 py-2.5 text-start transition-colors hover:bg-accent/40 aria-[current=page]:bg-primary/10'>
                  <span className='flex items-center gap-2 font-medium'><span className='truncate'>{b.name}</span>{status(b)}</span>
                  <span className='truncate text-xs text-muted-foreground'>{b.rhythm ?? meta.cycles[b.config.cycle]}{b.channelId ? ` · #${channelName(b.channelId)}` : ''}{b.round?.endsAt ? ` · fin ${dateTime(b.round.endsAt)}` : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {open === null || (typeof open === 'number' && !current)
        ? <EmptyState title={manage ? 'Choisis un classement ou crées-en un' : 'Choisis un classement'} icon={Trophy} />
        : <Editor key={current ? `${current.id}-${current.updatedAt}` : `new-${seed.n}`} board={current} initial={seed.draft} guild={guild} meta={meta} manage={manage} now={now} onDirty={onDirty} onOpen={(id) => { onDirty(false); setOpen(id) }} onDuplicate={duplicate} />}
      {pack && <CompanyPack guild={guild} meta={meta} taken={data.boards.map((b) => b.name)} onClose={() => setPack(false)} />}
      {dialog}
    </div>
  )
}

function Editor({ board, initial, guild, meta, manage, now, onDirty, onOpen, onDuplicate }: {
  board?: Board; initial: Draft; guild: GuildData; meta: Meta; manage: boolean; now: number
  onDirty: (dirty: boolean) => void; onOpen: (id: number | null) => void; onDuplicate: (board: Board) => void
}) {
  const qc = useQueryClient()
  const [base] = useState<Draft>(() => (board ? { id: board.id, name: board.name, enabled: board.enabled, channelId: board.channelId, config: { ...structuredClone(DEFAULT_CONFIG), ...board.config } } : initial))
  const [d, setD] = useState(base)
  const { confirm, dialog } = useConfirm()
  const c = d.config
  const set = (patch: Partial<Config>) => setD((prev) => ({ ...prev, config: { ...prev.config, ...patch } }))
  // A copy not saved yet must not be lost either
  const dirty = JSON.stringify(d) !== JSON.stringify(board ? base : newDraft())
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])

  const refresh = () => qc.invalidateQueries({ queryKey: ['leaderboards'] })
  const saved = (b: Board, message: string) => { if (b.error) toast.error(b.error); else toast.success(message); refresh(); onOpen(b.id) }
  const save = useMutation({ mutationFn: () => api<Board>(`/leaderboards/${guild.id}`, { method: 'PUT', body: d }), onSuccess: (b) => saved(b, b.enabled ? 'Enregistré et à jour sur Discord' : 'Enregistré, hors ligne') })
  const update = useMutation({ mutationFn: () => api<Board>(`/leaderboards/boards/${board!.id}/refresh`, { method: 'POST' }), onSuccess: (b) => saved(b, 'Classement recalculé') })
  const end = useMutation({ mutationFn: () => api<Board>(`/leaderboards/boards/${board!.id}/end`, { method: 'POST' }), onSuccess: (b) => saved(b, 'Concours terminé') })
  const remove = useMutation({ mutationFn: () => api(`/leaderboards/boards/${board!.id}`, { method: 'DELETE' }), onSuccess: () => { toast.success('Classement supprimé'); refresh(); onOpen(null) } })

  const players = c.who === 'players'
  const ready: Model[] = [...models(meta.metrics), ...companyModels(meta).map((m) => ({ ...m, cycle: 'week' as const }))]
  const ends = c.cycle !== 'all'
  // Never offered: above the bot, or carrying staff permissions (the bot refuses them too)
  const givable = guild.roles.filter((r) => r.editable && !r.dangerous)
  const missing = !d.name.trim() ? 'un nom'
    : !c.metrics.length ? 'une donnée à classer'
      : d.enabled && !d.channelId ? 'un salon'
        : c.cycle === 'once' && !c.endsAt ? 'la date de fin'
          : (players && ((ends && c.rewards.some((r) => !r.roleId)) || c.tiers.some((t) => !t.roleId || !(t.score > 0)))) ? 'un rôle ou un score dans les récompenses'
            : null
  // What starts the counters again on the server
  const counted = (x: Config) => JSON.stringify([x.who, x.metrics.map((m) => m.key).sort(), x.cycle, x.scope, x.startsAt, x.reset, x.every])
  const submit = async () => {
    if (missing) toast.error(`Il manque ${missing}.`)
    else if (!board?.round || counted(c) === counted(base.config) || await confirm({ title: 'Relancer la manche en cours ?', desc: 'Changer ce qui est compté ou le rythme efface la manche en cours sans résultat, puis en ouvre une nouvelle. Les manches passées restent.', confirmText: 'Enregistrer et relancer' })) save.mutate()
  }

  const number = (id: string, label: string, value: number, min: number, max: number, onChange: (n: number) => void, hint?: string) => (
    <div className='grid content-start gap-1.5'>
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type='number' min={min} max={max} value={value} disabled={!manage} onChange={(e) => onChange(Number(e.target.value) || 0)} onBlur={() => onChange(Math.max(min, Math.min(max, value)))} />
      {hint && <p className='text-xs text-muted-foreground'>{hint}</p>}
    </div>
  )
  const toggle = (label: string, checked: boolean, onChange: (v: boolean) => void, disabled = false) => (
    <label className='flex items-center gap-2 text-sm'><Switch checked={checked} disabled={!manage || disabled} onCheckedChange={onChange} /> {label}</label>
  )
  const roleSelect = (value: string, onChange: (id: string) => void) => (
    <div className={`grid flex-1 basis-40 gap-1.5 ${FILL}`}>
      <Label>Rôle</Label>
      <Select value={value || undefined} disabled={!manage} onValueChange={onChange}>
        <SelectTrigger aria-label='Rôle donné' className='w-full'><SelectValue placeholder='Choisir un rôle' /></SelectTrigger>
        <SelectContent>
          {value && !givable.some((r) => r.id === value) && <SelectItem value={value}>{guild.roles.find((r) => r.id === value)?.name ?? 'rôle supprimé'} (non proposable)</SelectItem>}
          {givable.map((r) => <SelectItem key={r.id} value={r.id}><span className='size-2 rounded-full' style={{ background: r.color === '#000000' ? 'var(--muted-foreground)' : r.color }} aria-hidden />@{r.name}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )

  const settings = (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
      {!board && manage && ready.length > 0 && (
        <Section title='Modèles tout prêts' description='Un clic remplit les réglages, tu peux tout changer ensuite.'>
          <div className='flex flex-wrap gap-2 p-4'>
            {ready.map((model) => (
              <Button key={model.name} size='sm' variant='outline' className='h-auto whitespace-normal py-1.5' onClick={() => setD((prev) => ({ ...prev, name: model.name, config: configOf(model) }))}>{model.name}</Button>
            ))}
          </div>
        </Section>
      )}

      <Section title='Message'>
        <div className='grid grid-cols-[minmax(0,1fr)] gap-5 p-4'>
          {toggle('En ligne sur Discord', d.enabled, (enabled) => setD({ ...d, enabled }))}
          <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'><Label htmlFor='lb-name'>Nom</Label><Input id='lb-name' maxLength={80} value={d.name} disabled={!manage} onChange={(e) => setD({ ...d, name: e.target.value })} /></div>
            <div className={`grid gap-1.5 ${FILL}`}><Label>Salon</Label><ChannelSelect channels={guild.channels} value={d.channelId} disabled={!manage} onChange={(channelId) => setD({ ...d, channelId })} label='Salon du classement' noneLabel='Choisir un salon' /></div>
          </div>
          <div className='grid gap-1.5'><Label htmlFor='lb-text'>Description</Label><Textarea id='lb-text' rows={2} maxLength={1000} value={c.description} disabled={!manage} onChange={(e) => set({ description: e.target.value })} /></div>
          <div className='grid gap-1.5'><Label htmlFor='lb-prize'>Lot à gagner (facultatif)</Label><Input id='lb-prize' maxLength={300} value={c.prize} disabled={!manage} placeholder='Un véhicule, 100 000 $…' onChange={(e) => set({ prize: e.target.value })} /><p className='text-xs text-muted-foreground'>Remis à la main : le panel te prévient à la fin.</p></div>
          <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-3'>
            <div className='grid content-start gap-1.5'><Label>Couleur</Label><ColorPicker value={c.color} disabled={!manage} onChange={(color) => set({ color })} /></div>
            {number('lb-top', 'Places affichées', c.topN, 3, 20, (topN) => set({ topN }))}
            {number('lb-refresh', 'Mise à jour (minutes)', c.refreshMinutes, 2, 1440, (refreshMinutes) => set({ refreshMinutes }))}
          </div>
          {toggle('Avec une image du podium', c.image, (image) => set({ image }))}
        </div>
      </Section>

      <Section title='Ce qui est classé'>
        <div className='grid grid-cols-[minmax(0,1fr)] gap-5 p-4'>
          <div className='grid gap-1.5 sm:max-w-xs'>
            <Label>Qui est classé</Label>
            <Select value={c.who} disabled={!manage} onValueChange={(v) => { const who = v as Who; set({ who, sectors: [], companies: [], metrics: c.metrics.filter((m) => meta.metrics.find((x) => x.key === m.key)?.who.includes(who)) }) }}>
              <SelectTrigger aria-label='Qui est classé' className='w-full'><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(WHO) as Who[]).map((w) => <SelectItem key={w} value={w}>{WHO[w]}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {c.who === 'jobs' && <CompaniesPicker meta={meta} sectors={c.sectors ?? []} companies={c.companies ?? []} manage={manage} onChange={set} />}
          <MetricsPicker catalog={meta.metrics} who={c.who} value={c.metrics} saved={base.config.metrics} manage={manage} onChange={(metrics) => set({ metrics })} />
        </div>
      </Section>

      <Section title='Rythme et participants'>
        <div className='grid grid-cols-[minmax(0,1fr)] gap-5 p-4'>
          <RhythmFields id='lb' value={c} cycles={meta.cycles} manage={manage} onChange={set} />
          <div className='grid grid-cols-[minmax(0,1fr)] gap-4 empty:hidden sm:grid-cols-2'>
            {players && (
              <div className='grid content-start gap-1.5'>
                <Label>Activité Discord comptée</Label>
                <Select value={c.scope} disabled={!manage} onValueChange={(v) => set({ scope: v as Config['scope'] })}>
                  <SelectTrigger aria-label='Activité Discord comptée' className='w-full'><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value='guild'>Sur ce serveur</SelectItem><SelectItem value='network'>Sur tout le réseau</SelectItem></SelectContent>
                </Select>
              </div>
            )}
          </div>
          <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>
            {ends && number('lb-winners', 'Gagnants', c.winners, 1, 10, (winners) => set({ winners }))}
            {number('lb-min', 'Score minimum pour apparaître', c.minScore, 0, 1_000_000_000, (minScore) => set({ minScore }), '0 = aucun.')}
          </div>
          {players && (
            <>
              {toggle('Seulement les membres du serveur (compte Discord lié pour le jeu)', c.membersOnly, (membersOnly) => set({ membersOnly }))}
              <div className='grid gap-1.5'><Label>Rôles exclus du classement</Label><RolesPicker roles={guild.roles} value={c.excludedRoleIds} disabled={!manage} onChange={(excludedRoleIds) => set({ excludedRoleIds })} label='Rôles exclus' /></div>
            </>
          )}
        </div>
      </Section>

      <Section title='Annonces'>
        <div className='grid grid-cols-[minmax(0,1fr)] gap-4 p-4'>
          <div className={`grid gap-1.5 sm:max-w-sm ${FILL}`}><Label>Salon des annonces</Label><ChannelSelect channels={guild.channels} value={c.announceChannelId} disabled={!manage} onChange={(announceChannelId) => set({ announceChannelId })} label='Salon des annonces' noneLabel='Le salon du classement' /></div>
          {ends && toggle('Annoncer les résultats', c.announceResults, (announceResults) => set({ announceResults }))}
          {ends && toggle('Mentionner les gagnants', c.pingWinners, (pingWinners) => set({ pingWinners }), !c.announceResults)}
          {toggle('Annoncer quand le n° 1 se fait dépasser', c.overtake.enabled, (enabled) => set({ overtake: { ...c.overtake, enabled } }))}
          {c.overtake.enabled && <div className='sm:max-w-sm'>{number('lb-wait', 'Attente entre deux annonces de dépassement (minutes)', c.overtake.waitMinutes, 1, 1440, (waitMinutes) => set({ overtake: { ...c.overtake, waitMinutes } }))}</div>}
          {toggle('Mentionner celui qui vient d’être dépassé', c.overtake.ping, (ping) => set({ overtake: { ...c.overtake, ping } }), !c.overtake.enabled)}
          {ends && <div className='sm:max-w-sm'>{number('lb-last', 'Dernier appel (heures avant la fin)', c.lastCallHours, 0, 168, (lastCallHours) => set({ lastCallHours }), '0 = pas de rappel.')}</div>}
          {ends && <div className='sm:max-w-sm'>{number('lb-settle', 'Résultats après la fin (minutes)', c.settleMinutes, 0, 120, (settleMinutes) => set({ settleMinutes }), 'Les derniers chiffres du jeu arrivent avec quelques minutes de retard : 10 conseillé.')}</div>}
        </div>
      </Section>

      {players && (
        <Section title='Rôles à gagner' description='Les rôles de staff, liés à un rang ou au-dessus du bot ne peuvent pas être donnés.'>
          <div className='grid grid-cols-[minmax(0,1fr)] gap-5 p-4'>
            {ends && (
              <div className='grid gap-3'>
                <div className='flex flex-wrap items-center justify-between gap-2'><span className='text-sm font-medium'>Par place, porté jusqu’au résultat suivant</span>{manage && c.rewards.length < 10 && <Button size='sm' variant='outline' onClick={() => set({ rewards: [...c.rewards, { place: Math.min(10, c.rewards.length + 1), roleId: '' }] })}><Plus /> Récompense</Button>}</div>
                {c.rewards.map((r, i) => (
                  <div key={i} className='flex flex-wrap items-end gap-2'>
                    <div className='w-24'>{number(`lb-place-${i}`, 'Place', r.place, 1, 10, (place) => set({ rewards: c.rewards.map((x, k) => (k === i ? { ...x, place } : x)) }))}</div>
                    {roleSelect(r.roleId, (roleId) => set({ rewards: c.rewards.map((x, k) => (k === i ? { ...x, roleId } : x)) }))}
                    {manage && <Button size='icon' variant='danger-ghost' aria-label='Retirer la récompense' onClick={() => set({ rewards: c.rewards.filter((_, k) => k !== i) })}><X /></Button>}
                  </div>
                ))}
              </div>
            )}
            <div className='grid gap-3'>
              <div className='flex flex-wrap items-center justify-between gap-2'><span className='text-sm font-medium'>Paliers, donnés dès que le score est atteint</span>{manage && c.tiers.length < 10 && <Button size='sm' variant='outline' onClick={() => set({ tiers: [...c.tiers, { score: 10, roleId: '' }] })}><Plus /> Palier</Button>}</div>
              {c.tiers.map((t, i) => (
                <div key={i} className='flex flex-wrap items-end gap-2'>
                  <div className='w-28'>{number(`lb-tier-${i}`, 'Score', t.score, 0, 1_000_000_000, (value) => set({ tiers: c.tiers.map((x, k) => (k === i ? { ...x, score: value } : x)) }))}</div>
                  {roleSelect(t.roleId, (roleId) => set({ tiers: c.tiers.map((x, k) => (k === i ? { ...x, roleId } : x)) }))}
                  {manage && <Button size='icon' variant='danger-ghost' aria-label='Retirer le palier' onClick={() => set({ tiers: c.tiers.filter((_, k) => k !== i) })}><X /></Button>}
                </div>
              ))}
              {c.tiers.length > 0 && c.cycle !== 'once' && toggle('Reprendre les rôles de palier à chaque remise à zéro', c.tiersTemporary, (tiersTemporary) => set({ tiersTemporary }))}
            </div>
          </div>
        </Section>
      )}

      {manage && <PreviewSection guildId={guild.id} config={c} />}

      {manage && !board && <div className='flex justify-end'><Button loading={save.isPending} disabled={Boolean(missing)} onClick={submit}><Save /> {d.enabled ? 'Créer et poster' : 'Créer'}</Button></div>}
      {manage && board && <SaveBar dirty={dirty} saving={save.isPending} onCancel={() => setD(base)} onSave={submit} />}
    </div>
  )

  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
      {board?.error && <Notice tone='danger' title='Le message n’est pas sur Discord'>{board.error}</Notice>}
      {board && manage && (
        <div className='flex flex-wrap justify-end gap-2'>
          <Button size='sm' variant='outline' disabled={dirty || !board.enabled} loading={update.isPending} onClick={() => update.mutate()}><RefreshCw /> Actualiser</Button>
          {board.round && (
            <Button size='sm' variant='outline' disabled={dirty || !board.enabled || (board.round.endsAt ?? now + 1) <= now} loading={end.isPending} onClick={async () => {
              const contest = board.config.cycle === 'once'
              if (await confirm({ title: `${contest ? 'Terminer' : 'Remettre à zéro'} « ${board.name} » maintenant ?`, desc: `Les résultats sont figés, annoncés et les rôles donnés.${contest ? '' : ' Une nouvelle manche repart tout de suite, jusqu’à la fin prévue.'} Impossible de revenir en arrière.`, confirmText: contest ? 'Terminer le concours' : 'Remettre à zéro', destructive: true })) end.mutate()
            }}>{board.config.cycle === 'once' ? <><Flag /> Terminer</> : <><RotateCcw /> Remettre à zéro</>}</Button>
          )}
          <Button size='sm' variant='outline' disabled={dirty} onClick={() => onDuplicate(board)}><Copy /> Dupliquer</Button>
          <Button size='sm' variant='danger-ghost' aria-label='Supprimer le classement' loading={remove.isPending} onClick={async () => {
            if (await confirm({ title: `Supprimer « ${board.name} » ?`, desc: 'Le message est retiré de Discord et l’historique est perdu. Les rôles déjà donnés restent aux membres.', confirmText: 'Supprimer', destructive: true })) remove.mutate()
          }}><Trash2 /></Button>
        </div>
      )}
      {!board ? settings : (
        <Tabs defaultValue='settings'>
          <TabsList className='h-auto flex-wrap [&>button]:h-8 [&>button]:flex-none'>
            <TabsTrigger value='settings'>Réglages</TabsTrigger>
            <TabsTrigger value='standings'>Classement et historique</TabsTrigger>
          </TabsList>
          <TabsContent value='settings' forceMount className='mt-4 data-[state=inactive]:hidden'>{settings}</TabsContent>
          <TabsContent value='standings' className='mt-4'><StandingsView board={board} /></TabsContent>
        </Tabs>
      )}
      {dialog}
    </div>
  )
}

// Which companies take part: whole kinds, or some picked one by one
function CompaniesPicker({ meta, sectors, companies, manage, onChange }: { meta: Meta; sectors: string[]; companies: string[]; manage: boolean; onChange: (patch: { sectors?: string[]; companies?: string[] }) => void }) {
  const flip = (list: string[], key: string) => (list.includes(key) ? list.filter((x) => x !== key) : [...list, key])
  const known = meta.companies ?? []
  const gone = companies.filter((key) => !known.some((c) => c.key === key)).map((key) => ({ key, name: `${key} (absente)`, sector: '' }))
  const chip = 'rounded-full border px-3 py-1 text-sm transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-60 aria-pressed:border-primary aria-pressed:bg-primary/10'
  if (!known.length && !gone.length && !sectors.length) return null
  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-3'>
      <div className='grid gap-1.5'>
        <span className='text-sm font-medium'>Entreprises en concurrence</span>
        <p className='text-xs text-muted-foreground'>{sectors.length || companies.length ? 'Seulement celles choisies ci-dessous.' : 'Toutes. Choisis un type ou des entreprises pour limiter.'}</p>
      </div>
      <div className='flex flex-wrap gap-2'>
        {(meta.sectors ?? []).map((s) => <button key={s.key} type='button' disabled={!manage} aria-pressed={sectors.includes(s.key)} className={chip} onClick={() => onChange({ sectors: flip(sectors, s.key) })}>{s.label}</button>)}
      </div>
      <details className='rounded-md border px-3 py-2 text-sm' open={companies.length > 0 || undefined}>
        <summary className='cursor-pointer text-muted-foreground'>Choisir une par une{companies.length ? ` (${companies.length})` : ''}</summary>
        <div className='mt-3 flex flex-wrap gap-2'>
          {[...known, ...gone].map((c) => {
            const included = sectors.includes(c.sector)
            return <button key={c.key} type='button' disabled={!manage || included} title={included ? 'Déjà prise avec son type' : undefined} aria-pressed={included || companies.includes(c.key)} className={chip} onClick={() => onChange({ companies: flip(companies, c.key) })}>{c.name}</button>
          })}
        </div>
      </details>
    </div>
  )
}

// When the counters start again and until when. Shared by the editor and the launch of several contests
function RhythmFields({ id, value: c, cycles, manage, onChange }: { id: string; value: Config; cycles: Record<Cycle, string>; manage: boolean; onChange: (patch: Partial<Config>) => void }) {
  const { reset, every } = c
  const clocked = c.cycle === 'day' || c.cycle === 'week' || c.cycle === 'month'
  const recurring = clocked || c.cycle === 'custom'
  const like = reset.hour === 6 && reset.minute === 0 && ((c.cycle === 'week' && reset.weekday === 1) || (c.cycle === 'month' && reset.monthday === 1))
  const pad = (n: number) => String(n).padStart(2, '0')
  const date = (key: 'startsAt' | 'endsAt' | 'untilAt', label: string, hint?: string) => (
    <div className='grid min-w-0 content-start gap-1.5'>
      <Label htmlFor={`${id}-${key}`}>{label}</Label>
      <Input id={`${id}-${key}`} type='datetime-local' disabled={!manage} value={c[key] ? toInput(c[key]) : ''} onChange={(e) => onChange({ [key]: fromInput(e.target.value) })} />
      {hint && <p className='text-xs text-muted-foreground'>{hint}</p>}
    </div>
  )
  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>
      <div className={`grid content-start gap-1.5 ${FILL}`}>
        <Label>Remise à zéro</Label>
        <Select value={c.cycle} disabled={!manage} onValueChange={(v) => onChange({ cycle: v as Cycle, settleMinutes: v === 'week' || v === 'month' ? 10 : 0 })}>
          <SelectTrigger aria-label='Remise à zéro' className='w-full'><SelectValue /></SelectTrigger>
          <SelectContent>{(Object.keys(cycles) as Cycle[]).map((k) => <SelectItem key={k} value={k}>{cycles[k]}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {c.cycle === 'week' && (
        <div className={`grid content-start gap-1.5 ${FILL}`}>
          <Label>Jour</Label>
          <Select value={String(reset.weekday)} disabled={!manage} onValueChange={(v) => onChange({ reset: { ...reset, weekday: Number(v) } })}>
            <SelectTrigger aria-label='Jour de la remise à zéro' className='w-full'><SelectValue /></SelectTrigger>
            <SelectContent>{WEEKDAYS.map(([n, label]) => <SelectItem key={n} value={String(n)}>{label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      )}
      {c.cycle === 'month' && (
        <div className={`grid content-start gap-1.5 ${FILL}`}>
          <Label>Jour du mois</Label>
          <Select value={String(reset.monthday)} disabled={!manage} onValueChange={(v) => onChange({ reset: { ...reset, monthday: Number(v) } })}>
            <SelectTrigger aria-label='Jour du mois de la remise à zéro' className='w-full'><SelectValue /></SelectTrigger>
            <SelectContent>{Array.from({ length: 28 }, (_, i) => <SelectItem key={i} value={String(i + 1)}>{i ? `Le ${i + 1}` : 'Le 1er'}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      )}
      {clocked && (
        <div className='grid min-w-0 content-start gap-1.5'>
          <Label htmlFor={`${id}-time`}>Heure (Paris)</Label>
          <Input id={`${id}-time`} type='time' disabled={!manage} value={`${pad(reset.hour)}:${pad(reset.minute)}`} onChange={(e) => { const [hour, minute] = e.target.value.split(':').map(Number); if (e.target.value) onChange({ reset: { ...reset, hour, minute } }) }} />
        </div>
      )}
      {c.cycle === 'custom' && (
        <>
          <div className={`grid content-start gap-1.5 ${FILL}`}>
            <Label htmlFor={`${id}-every`}>Durée d’une manche</Label>
            <div className='flex gap-2'>
              <Input id={`${id}-every`} type='number' min={1} max={LONGEST[every.unit]} className='w-24' disabled={!manage} value={every.n || ''} onChange={(e) => onChange({ every: { ...every, n: Number(e.target.value) || 0 } })} onBlur={() => onChange({ every: { ...every, n: Math.max(1, Math.min(LONGEST[every.unit], Math.round(every.n))) } })} />
              <div className={`flex-1 ${FILL}`}>
                <Select value={every.unit} disabled={!manage} onValueChange={(v) => { const unit = v as Unit; onChange({ every: { unit, n: Math.min(every.n, LONGEST[unit]) } }) }}>
                  <SelectTrigger aria-label='Unité de la durée' className='w-full'><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value='hours'>heures</SelectItem><SelectItem value='days'>jours</SelectItem><SelectItem value='weeks'>semaines</SelectItem></SelectContent>
                </Select>
              </div>
            </div>
          </div>
          {date('startsAt', 'Première manche', 'Vide : dès le lancement. Les suivantes s’enchaînent.')}
        </>
      )}
      {c.cycle === 'once' && (
        <>
          {date('startsAt', 'Début', 'Vide : dès le lancement.')}
          <div className='grid content-start gap-1.5'>
            {date('endsAt', 'Fin')}
            {manage && (
              <div className='flex flex-wrap gap-1.5'>
                {([['24 h', 1], ['3 jours', 3], ['7 jours', 7], ['14 jours', 14], ['30 jours', 30]] as const).map(([label, days]) => <Button key={label} type='button' size='sm' variant='outline' onClick={() => onChange({ endsAt: Math.floor(((c.startsAt ?? Date.now()) + days * 86_400_000) / 60_000) * 60_000 })}>{label}</Button>)}
              </div>
            )}
          </div>
        </>
      )}
      {recurring && date('untilAt', 'S’arrête le (facultatif)', 'Vide : sans fin. La manche en cours à cette date va jusqu’au bout.')}
      {clocked && (
        <p className='text-xs text-muted-foreground sm:col-span-2'>
          {like
            ? `Même horaire que le jeu : la période en cours compte déjà, sauf ce qui n’existe qu’en total (argent, véhicules${c.cycle === 'month' ? ', heures de service' : ''}).`
            : 'Horaire différent des semaines et des mois du jeu : pour les données du jeu, la première manche compte à partir du lancement.'}
        </p>
      )}
    </div>
  )
}

// A contest has an end: no "since always"
const PACK_CYCLES = (cycles: Record<Cycle, string>) => Object.fromEntries(Object.entries(cycles).filter(([key]) => key !== 'all')) as Record<Cycle, string>

// Several contests between companies started at once, one message each
function CompanyPack({ guild, meta, taken, onClose }: { guild: GuildData; meta: Meta; taken: string[]; onClose: () => void }) {
  const qc = useQueryClient()
  const { can } = useMe()
  const known = new Map(meta.metrics.map((m) => [m.key, m]))
  const list = companyModels(meta).map((m) => ({ ...m, exists: taken.includes(m.name), refused: m.metrics.some((x) => known.get(x.key)?.money) && !can('fivemdata.economy') }))
  const [chosen, setChosen] = useState<string[]>(() => list.filter((m) => !m.exists && !m.refused).slice(0, 6).map((m) => m.name))
  const [channelId, setChannelId] = useState<string | null>(null)
  const [c, setC] = useState<Config>(() => structuredClone(DEFAULT_CONFIG))
  const set = (patch: Partial<Config>) => setC((prev) => ({ ...prev, ...patch }))
  const number = (id: string, label: string, value: number, min: number, max: number, onChange: (n: number) => void) => (
    <div className='grid content-start gap-1.5'><Label htmlFor={id}>{label}</Label><Input id={id} type='number' min={min} max={max} value={value} disabled={launch.isPending} onChange={(e) => onChange(Number(e.target.value) || 0)} onBlur={() => onChange(Math.max(min, Math.min(max, value)))} /></div>
  )
  const [prize, setPrize] = useState('')
  const room = 25 - taken.length
  const launch = useMutation({
    mutationFn: async () => {
      let done = 0
      for (const model of list.filter((m) => chosen.includes(m.name))) {
        try {
          const b = await api<Board>(`/leaderboards/${guild.id}`, { method: 'PUT', body: { name: model.name, enabled: true, channelId, config: { ...c, who: 'jobs', sectors: model.sectors ?? [], metrics: model.metrics, description: model.description, prize } } })
          // Created, but Discord refused the message: the next ones would fail the same way
          if (b.error) throw new Error(b.error)
          done++
          setChosen((prev) => prev.filter((name) => name !== model.name))
        } catch (error) {
          throw new Error(`« ${model.name} » : ${(error as Error).message}${done ? ` (${done} déjà lancé${done > 1 ? 's' : ''})` : ''}`, { cause: error })
        }
      }
      return done
    },
    onSuccess: (n) => { toast.success(`${n} concours lancé${n > 1 ? 's' : ''}`); onClose() },
    onError: (error) => toast.error(error.message),
    onSettled: () => qc.invalidateQueries({ queryKey: ['leaderboards'] }),
  })
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !launch.isPending) onClose() }}>
      <DialogContent className='max-h-[90dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto'>
        <DialogHeader>
          <DialogTitle>Concours entre entreprises</DialogTitle>
          <DialogDescription>Un message par concours, mis à jour tout seul, avec les gagnants annoncés à la fin.</DialogDescription>
        </DialogHeader>
        <div className='grid gap-1'>
          {list.map((m) => (
            <label key={m.name} className='flex items-start gap-2 rounded px-2 py-1.5 text-sm hover:bg-accent'>
              <Checkbox className='mt-0.5' checked={chosen.includes(m.name)} disabled={launch.isPending || m.exists || m.refused} onCheckedChange={(v) => setChosen((prev) => (v ? [...prev, m.name] : prev.filter((x) => x !== m.name)))} />
              <span className='min-w-0'>{m.name}<span className='block text-xs text-muted-foreground'>{m.exists ? 'Déjà lancé.' : m.refused ? 'Il te faut le droit de voir l’argent du jeu.' : m.description}</span></span>
            </label>
          ))}
        </div>
        <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>
          <div className={`grid content-start gap-1.5 ${FILL}`}><Label>Salon</Label><ChannelSelect channels={guild.channels} value={channelId} onChange={setChannelId} label='Salon des concours' noneLabel='Choisir un salon' /></div>
        </div>
        <RhythmFields id='pack' value={c} cycles={PACK_CYCLES(meta.cycles)} manage={!launch.isPending} onChange={set} />
        <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>
          {number('pack-winners', 'Gagnants annoncés', c.winners, 1, 10, (winners) => set({ winners }))}
          {number('pack-refresh', 'Mise à jour (minutes)', c.refreshMinutes, 2, 1440, (refreshMinutes) => set({ refreshMinutes }))}
          {number('pack-last', 'Dernier appel (heures avant la fin)', c.lastCallHours, 0, 168, (lastCallHours) => set({ lastCallHours }))}
          {number('pack-settle', 'Résultats après (minutes)', c.settleMinutes, 0, 120, (settleMinutes) => set({ settleMinutes }))}
        </div>
        <div className='grid gap-1.5'><Label htmlFor='pack-prize'>Lot pour chaque concours (facultatif)</Label><Input id='pack-prize' maxLength={300} value={prize} placeholder='500 000 $ dans le coffre, une pub offerte…' onChange={(e) => setPrize(e.target.value)} /></div>
        {chosen.length > room && <p className='text-sm text-destructive'>25 classements au maximum par serveur : il en reste {Math.max(0, room)}.</p>}
        <DialogFooter>
          <Button variant='outline' disabled={launch.isPending} onClick={onClose}>Annuler</Button>
          <Button className='h-auto min-h-9' loading={launch.isPending} disabled={!chosen.length || !channelId || chosen.length > room || (c.cycle === 'once' && !c.endsAt)} onClick={() => launch.mutate()}><Trophy /> Lancer {chosen.length || ''} concours</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function MetricsPicker({ catalog, who, value, saved, manage, onChange }: { catalog: Metric[]; who: Who; value: Chosen[]; saved: Chosen[]; manage: boolean; onChange: (metrics: Chosen[]) => void }) {
  const { can } = useMe()
  const [search, setSearch] = useState('')
  const known = new Map(catalog.map((m) => [m.key, m]))
  // Game figures made public by a ranking need the right to see them, except those already there
  const allowed = (m: Metric) => saved.some((s) => s.key === m.key) || ((!isGame(m.key) || can('fivemdata.view')) && (!m.money || can('fivemdata.economy')))
  const words = search.trim().toLowerCase()
  const found = catalog.filter((m) => m.who.includes(who) && (!words || `${m.label} ${m.group}`.toLowerCase().includes(words)))
  const groups = [...new Set(found.map((m) => m.group))]
  const full = value.length >= MAX_METRICS
  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-3'>
      <div className='grid gap-2'>
        <span className='text-sm font-medium'>Données classées ({value.length}/{MAX_METRICS})</span>
        {!value.length && <p className='text-sm text-muted-foreground'>Choisis-en au moins une ci-dessous.</p>}
        {value.map((chosen) => {
          const m = known.get(chosen.key)
          return (
            <div key={chosen.key} className='flex flex-wrap items-center gap-2 rounded-md border px-3 py-1.5 text-sm'>
              <span className='min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]'>{m?.label ?? `${chosen.key} (absente)`}</span>
              {m?.best && <Pill tone='info'>Record</Pill>}
              {value.length > 1 && (
                <label className='flex items-center gap-1.5 text-xs text-muted-foreground'>Points par unité
                  <Input type='number' min={0} step='any' className='h-8 w-20' disabled={!manage} value={chosen.weight} onChange={(e) => onChange(value.map((x) => (x.key === chosen.key ? { ...x, weight: Number(e.target.value) } : x)))} />
                </label>
              )}
              {manage && <Button size='icon' variant='ghost' aria-label={`Retirer ${m?.label ?? chosen.key}`} onClick={() => onChange(value.filter((x) => x.key !== chosen.key))}><X /></Button>}
            </div>
          )
        })}
      </div>
      {manage && (
        <>
          <Input type='search' value={search} onChange={(e) => setSearch(e.target.value)} placeholder='Chercher : vocal, pêche, argent…' aria-label='Chercher une donnée' />
          <div className='max-h-72 overflow-y-auto rounded-md border p-2'>
            {!groups.length && <p className='p-2 text-sm text-muted-foreground'>Aucune donnée trouvée.</p>}
            {groups.map((group) => (
              <fieldset key={group} className='mb-2'>
                <legend className='px-2 py-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase'>{group}</legend>
                <div className='grid grid-cols-[minmax(0,1fr)] sm:grid-cols-2'>
                  {found.filter((m) => m.group === group).map((m) => {
                    const checked = value.some((x) => x.key === m.key)
                    return (
                      <label key={m.key} className='flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-accent' title={allowed(m) ? undefined : 'Il te faut le droit de voir ces données du jeu'}>
                        <Checkbox checked={checked} disabled={!checked && (full || !allowed(m))} onCheckedChange={() => onChange(checked ? value.filter((x) => x.key !== m.key) : [...value, { key: m.key, weight: 1 }])} />
                        <span className='min-w-0 [overflow-wrap:anywhere]'>{m.label}</span>
                        {m.best && <Pill tone='info'>Record</Pill>}
                        {m.empty?.includes(who) && <span className='shrink-0 text-xs text-muted-foreground'>rien encore</span>}
                      </label>
                    )
                  })}
                </div>
              </fieldset>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function Ranking({ entries, unit }: { entries: (Omit<Entry, 'avatar'> & { avatar?: string | null })[]; unit: string }) {
  return (
    <ol className='divide-y'>
      {entries.map((e) => {
        const name = e.name ?? 'Joueur'
        return (
          <li key={e.key} className='flex items-center gap-3 px-4 py-2 text-sm'>
            <span className='w-7 shrink-0 text-end font-semibold tabular-nums'>{e.rank}</span>
            <UserAvatar src={e.avatar} name={name} />
            <span className='min-w-0 flex-1 truncate'>{name}</span>
            <span className='shrink-0 tabular-nums'>{score(e.value, unit)}</span>
          </li>
        )
      })}
    </ol>
  )
}

const PERIOD: Record<Cycle, string> = { day: 'aujourd’hui', week: 'la semaine en cours', month: 'le mois en cours', custom: 'la manche en cours', all: 'les totaux depuis toujours', once: 'le concours' }

function PreviewSection({ guildId, config }: { guildId: string; config: Config }) {
  const preview = useMutation({ mutationFn: (body: Config) => api<Preview>(`/leaderboards/${guildId}/preview`, { method: 'POST', body }) })
  const stale = preview.variables && JSON.stringify(preview.variables) !== JSON.stringify(config)
  const data = preview.data
  return (
    <Section title='Aperçu' description='Les 10 premiers avec ces réglages, sans rien enregistrer.' actions={<Button size='sm' variant='outline' disabled={!config.metrics.length} loading={preview.isPending} onClick={() => preview.mutate(config)}><Eye /> Voir l’aperçu</Button>}>
      {data && (
        <>
          <p className='border-b px-4 py-2 text-xs text-muted-foreground'>
            Période utilisée : {PERIOD[data.cycle]}{data.cycle !== config.cycle ? ' (à titre d’exemple, le vrai classement comptera sur son propre rythme)' : ''}. {data.total} classé{data.total > 1 ? 's' : ''}.{stale ? ' Réglages modifiés : relance l’aperçu.' : ''}
          </p>
          {data.entries.length ? <Ranking entries={data.entries} unit={data.unit} /> : <EmptyState title='Personne pour l’instant' icon={Trophy} />}
        </>
      )}
    </Section>
  )
}

function StandingsView({ board }: { board: Board }) {
  const { data } = useQuery({ queryKey: ['leaderboards', 'standings', board.id], queryFn: () => api<Standings>(`/leaderboards/boards/${board.id}/standings`), refetchInterval: 60_000 })
  if (!data) return <Skeleton className='h-72 w-full' />
  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
      <Section title='En ce moment' description={data.total > data.entries.length ? `Les ${data.entries.length} premiers sur ${data.total}.` : undefined}>
        {data.entries.length ? <Ranking entries={data.entries} unit={data.unit} /> : <EmptyState title={board.round ? 'Personne n’a encore marqué' : 'Aucune manche en cours'} icon={Trophy} />}
      </Section>
      <Section title='Manches passées'>
        {!data.history.length ? <EmptyState title='Pas encore de résultat' icon={Trophy} /> : (
          <ul className='divide-y'>
            {data.history.map((round) => (
              <li key={round.startsAt} className='grid grid-cols-[minmax(0,1fr)] gap-1 px-4 py-3 text-sm'>
                <span className='font-medium'>Du {dateTime(round.startsAt)} au {dateTime(Math.min(round.endsAt ?? round.endedAt, round.endedAt))}</span>
                {!round.results.length && <span className='text-muted-foreground'>Personne n’a marqué.</span>}
                {round.results.slice(0, board.config.winners).map((w) => (
                  <span key={w.key} className='text-muted-foreground [overflow-wrap:anywhere]'>{w.rank}. <span className='text-foreground'>{w.name ?? 'Joueur'}</span> · {score(w.value, data.unit)}</span>
                ))}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  )
}
