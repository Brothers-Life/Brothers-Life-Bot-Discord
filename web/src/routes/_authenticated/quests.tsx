import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleCheck, ExternalLink, Flame, ListChecks, Plus, RefreshCw, Shuffle, X } from 'lucide-react'
import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'
import type { Channel, Role } from '@/lib/types'
import { useMe } from '@/hooks/use-me'
import { Page, Section, EmptyState, GuildIcon, Notice, Pill, UserAvatar } from '@/components/app/ui'
import { ChannelSelect } from '@/components/app/pickers'
import { ColorPicker } from '@/components/app/color-picker'
import { SaveBar, useConfirm, useDiscardGuard } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

// Selects fill their column and cut a long channel or role name instead of widening the page
const FILL = 'min-w-0 [&>[data-slot=select-trigger]]:w-full [&>[data-slot=select-trigger]]:min-w-0 [&_[data-slot=select-value]]:!block [&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:truncate'

export const Route = createFileRoute('/_authenticated/quests')({
  component: QuestsPage,
})

type Metric = { key: string; label: string; unit: string; group: string; phrase: string; suggested: number }
type Quest = { key: string; target: number; label: string }
type Config = {
  enabled: boolean; channelId: string | null; pingRoleId: string | null; count: number; scope: 'guild' | 'network'; color: string
  pool: Quest[]; weeklyRoleId: string | null; streakRewards: { weeks: number; roleId: string }[]; excuseAbsences: boolean
}
type User = { name: string; avatar: string | null } | null
type Week = {
  startsAt: number; endsAt: number; quests: { key: string; target: number; text: string; done: number }[]; participants: number
  finishers: { userId: string; user: User; completedAt: number; streak: number }[]; error: string | null; messageUrl: string | null
}
type State = {
  config: Config; week: Week | null
  streaks: { userId: string; user: User; streak: number; best: number; total: number }[]
  history: { startsAt: number; texts: string[]; finished: number }[]
}
type GuildData = { id: string; name: string; isMain?: boolean; channels?: Channel[]; roles: Role[] }
type Meta = { guilds: GuildData[]; metrics: Metric[] }

const NONE = 'none'
const MAX_POOL = 20
const MAX_REWARDS = 10
const SHORT_LIST = 8

const n = (v: number) => v.toLocaleString('fr-FR')
const weeksOf = (v: number) => `${n(v)} semaine${v > 1 ? 's' : ''}`
const nameOf = (userId: string, user: User) => user?.name ?? `Membre ${userId.slice(-4)}`
// The weeks change at 6 in Paris, wherever the reader is
const day = (at: number) => new Date(at).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long' })
const shortDay = (at: number) => new Date(at).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric', month: 'long', year: 'numeric' })
// Same sentence as the bot writes: "mini-jeu(x)" becomes singular or plural
const fill = (metric: Metric, target: number) => metric.phrase.replace('{n}', target.toLocaleString('fr-FR', { maximumFractionDigits: 1 })).replace(/\((\w)\)/g, target >= 2 ? '$1' : '')
const phraseOf = (quest: Quest, metric?: Metric) => quest.label.trim() || (metric ? fill(metric, quest.target) : quest.key)
// Never drawn on a server without a mini-game channel
const isMiniGame = (key: string) => key === 'discord.games' || key === 'discord.gamewins'

function QuestsPage() {
  const { data, error, isFetching, refetch } = useQuery({ queryKey: ['quests'], queryFn: () => api<Meta>('/quests') })
  const [selected, setSelected] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const { guard, dialog } = useDiscardGuard(dirty)
  const guild = data?.guilds.find((g) => g.id === selected) ?? data?.guilds.find((g) => g.isMain) ?? data?.guilds[0]
  return (
    <Page title='Quêtes de la semaine' description='Chaque lundi à 6 h, le bot tire des quêtes dans ta liste. Les membres suivent leur avancée avec /quetes ou le bouton sous le message. Tout finir chaque semaine fait grandir leur série.'>
      {error && !data && <LoadError error={error} loading={isFetching} onRetry={() => void refetch()} />}
      {!data && !error && <Skeleton className='h-96 w-full' />}
      {data && !guild && <EmptyState title='Aucun serveur' icon={ListChecks}>Le bot n’est présent sur aucun serveur actif du réseau.</EmptyState>}
      {data && guild && (
        <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
          {data.guilds.length > 1 && (
            <nav aria-label='Serveurs' className='flex gap-2 overflow-x-auto pb-1'>
              {data.guilds.map((g) => (
                <button key={g.id} type='button' onClick={() => { if (g.id !== guild.id) void guard(() => { setDirty(false); setSelected(g.id) }) }} aria-current={g.id === guild.id ? 'page' : undefined} className='flex max-w-64 shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors hover:bg-accent aria-[current=page]:border-primary aria-[current=page]:bg-primary/10'>
                  <GuildIcon name={g.name} className='size-5' /><span className='truncate'>{g.name}</span>
                </button>
              ))}
            </nav>
          )}
          <GuildQuests key={guild.id} guild={guild} metrics={data.metrics} onDirty={setDirty} />
        </div>
      )}
      {dialog}
    </Page>
  )
}

function LoadError({ error, loading, onRetry }: { error: unknown; loading: boolean; onRetry: () => void }) {
  return (
    <Notice tone='danger' title='Impossible de charger les quêtes'>
      <p>{errorMessage(error)}</p>
      <Button size='sm' variant='outline' className='mt-2 text-foreground' loading={loading} onClick={onRetry}><RefreshCw /> Réessayer</Button>
    </Notice>
  )
}

// What still prevents saving, in words
function missingIn(c: Config): string | null {
  if (c.enabled && !c.channelId) return 'Choisis le salon des quêtes.'
  if (!c.pool.length) return 'Ajoute au moins une quête à la liste.'
  if (c.enabled && c.pool.length < c.count) return `Mets au moins ${c.count} quêtes dans la liste.`
  if (c.pool.some((q) => !(q.target >= 0.1))) return 'Chaque quête a besoin d’un objectif plus grand que 0.'
  if (c.streakRewards.some((r) => !r.roleId)) return 'Choisis un rôle pour chaque longueur de série.'
  if (c.streakRewards.some((r) => !(r.weeks >= 1 && r.weeks <= 104))) return 'La longueur d’une série va de 1 à 104 semaines.'
  if (new Set(c.streakRewards.map((r) => r.weeks)).size < c.streakRewards.length) return 'Deux rôles ont la même longueur de série.'
  return null
}

function GuildQuests({ guild, metrics, onDirty }: { guild: GuildData; metrics: Metric[]; onDirty: (dirty: boolean) => void }) {
  const { can } = useMe()
  const manage = can('quests.manage')
  const qc = useQueryClient()
  const key = ['quests', guild.id]
  const { data, error, isFetching, refetch } = useQuery({ queryKey: key, queryFn: () => api<State>(`/quests/${guild.id}`), refetchInterval: 60_000 })
  const [tab, setTab] = useState('week')
  // Only what is being changed: without a draft, the page follows the server
  const [draft, setDraft] = useState<Config | null>(null)
  const { confirm, dialog } = useConfirm()

  const change = (next: Config | null) => {
    const real = next && JSON.stringify(next) !== JSON.stringify(data?.config) ? next : null
    setDraft(real)
    onDirty(real !== null)
  }
  const save = useMutation({
    mutationFn: (body: Config) => api<State>(`/quests/${guild.id}`, { method: 'PUT', body }),
    onSuccess: (state) => { qc.setQueryData(key, state); setDraft(null); onDirty(false); toast.success('Réglages enregistrés') },
  })
  const redraw = useMutation({
    mutationFn: () => api<State>(`/quests/${guild.id}/redraw`, { method: 'POST' }),
    onSuccess: (state) => { qc.setQueryData(key, state); toast.success('Nouvelles quêtes tirées') },
  })

  if (!data) return error ? <LoadError error={error} loading={isFetching} onRetry={() => void refetch()} /> : <Skeleton className='h-96 w-full' />
  const config = draft ?? data.config
  const submit = () => {
    const missing = missingIn(config)
    if (missing) toast.error(missing)
    else save.mutate(config)
  }
  const askRedraw = async () => {
    const ok = await confirm({
      title: 'Tirer d’autres quêtes ?',
      desc: 'Les quêtes de cette semaine sont remplacées sur Discord. Ceux qui ont déjà tout fini gardent leur semaine. Pour les autres, seules les nouvelles quêtes comptent.',
      confirmText: 'Tirer d’autres quêtes',
      destructive: true,
    })
    if (ok) redraw.mutate()
  }

  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className='h-auto flex-wrap [&>button]:h-8 [&>button]:flex-none'>
          <TabsTrigger value='week'>Cette semaine</TabsTrigger>
          <TabsTrigger value='settings'>Réglages et récompenses</TabsTrigger>
        </TabsList>
        <TabsContent value='week' className='mt-4 grid grid-cols-[minmax(0,1fr)] gap-6'>
          <CurrentWeek state={data} manage={manage} dirty={draft !== null} redrawing={redraw.isPending} onRedraw={() => void askRedraw()} onSettings={() => setTab('settings')} />
          {(data.streaks.length > 0 || data.week) && <Streaks streaks={data.streaks} />}
          {(data.history.length > 0 || data.week) && <History history={data.history} />}
        </TabsContent>
        <TabsContent value='settings' className='mt-4'>
          <Settings config={config} guild={guild} metrics={metrics} manage={manage} onChange={change} />
        </TabsContent>
      </Tabs>
      {manage && <SaveBar dirty={draft !== null} saving={save.isPending} onCancel={() => change(null)} onSave={submit} />}
      {dialog}
    </div>
  )
}

function CurrentWeek({ state, manage, dirty, redrawing, onRedraw, onSettings }: { state: State; manage: boolean; dirty: boolean; redrawing: boolean; onRedraw: () => void; onSettings: () => void }) {
  const { week, config } = state
  const [all, setAll] = useState(false)
  if (!week) {
    return (
      <Section title='Quêtes en cours'>
        <EmptyState title={config.enabled ? 'Aucune quête en cours' : 'Les quêtes sont arrêtées'} icon={ListChecks}>
          <p>{config.enabled ? 'Les premières arrivent au prochain tirage.' : manage ? 'Choisis un salon et relis la liste, puis allume-les : les premières quêtes partent dès l’enregistrement.' : 'Rien n’est proposé aux membres de ce serveur en ce moment.'}</p>
          {manage && !config.enabled && <Button className='mt-4' onClick={onSettings}>Régler les quêtes</Button>}
        </EmptyState>
      </Section>
    )
  }
  const shown = all ? week.finishers : week.finishers.slice(0, SHORT_LIST)
  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
      {week.error && <Notice tone='danger' title='Le message n’est pas à jour sur Discord'>{week.error}</Notice>}
      <Section
        title='Quêtes en cours'
        description={`Jusqu’au ${day(week.endsAt)}, 6 h. ${week.participants ? `${n(week.participants)} participant${week.participants > 1 ? 's' : ''}, ${n(week.finishers.length)} ${week.finishers.length > 1 ? 'ont' : 'a'} tout fini.` : 'Personne n’a encore commencé.'}`}
        actions={
          <div className='flex flex-wrap gap-2'>
            {week.messageUrl && <Button size='sm' variant='outline' asChild><a href={week.messageUrl} target='_blank' rel='noreferrer'><ExternalLink /> Voir sur Discord</a></Button>}
            {manage && config.enabled && <Button size='sm' variant='outline' disabled={dirty} title={dirty ? 'Enregistre d’abord tes réglages' : undefined} loading={redrawing} onClick={onRedraw}><Shuffle /> Tirer d’autres quêtes</Button>}
          </div>
        }
      >
        <ol className='divide-y'>
          {week.quests.map((q) => {
            const percent = week.participants ? Math.min(100, Math.round((q.done / week.participants) * 100)) : 0
            return (
              <li key={q.key} className='grid grid-cols-[minmax(0,1fr)] gap-2 px-4 py-3.5'>
                <div className='flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1'>
                  <span className='min-w-0 font-medium [overflow-wrap:anywhere]'>{q.text}</span>
                  <span className='text-sm text-muted-foreground tabular-nums'>{q.done ? `${n(q.done)} ${q.done > 1 ? 'l’ont réussie' : 'l’a réussie'}` : 'Pas encore réussie'}</span>
                </div>
                <span aria-hidden className='block h-2 overflow-hidden rounded-sm bg-muted'><span className='block h-full rounded-sm bg-primary' style={{ width: `${percent}%` }} /></span>
              </li>
            )
          })}
        </ol>
        {week.finishers.length > 0 && (
          <div className='grid gap-3 border-t p-4'>
            <h3 className='flex items-center gap-2 text-sm font-medium'><CircleCheck className='size-4 text-success' aria-hidden /> Ont tout fini</h3>
            <ul className='grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4'>
              {shown.map((f) => {
                const name = nameOf(f.userId, f.user)
                return (
                  <li key={f.userId} className='flex items-center gap-3 text-sm'>
                    <UserAvatar src={f.user?.avatar} name={name} />
                    <span className='grid min-w-0'>
                      <span className='truncate font-medium' title={name}>{name}</span>
                      <span className='text-xs text-muted-foreground'>{f.streak > 1 ? `${weeksOf(f.streak)} de suite` : 'Première semaine de sa série'}</span>
                    </span>
                  </li>
                )
              })}
            </ul>
            {week.finishers.length > SHORT_LIST && <Button size='sm' variant='ghost' className='justify-self-start' aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Réduire la liste' : `Voir les ${week.finishers.length}`}</Button>}
          </div>
        )}
      </Section>
    </div>
  )
}

function Streaks({ streaks }: { streaks: State['streaks'] }) {
  const [all, setAll] = useState(false)
  const shown = all ? streaks : streaks.slice(0, SHORT_LIST)
  return (
    <Section title='Les plus longues séries' description='Le nombre de semaines finies à la suite.'>
      {!streaks.length ? <EmptyState title='Aucune série pour l’instant' icon={Flame}>La première commence dès qu’un membre finit toutes ses quêtes.</EmptyState> : (
        <>
          <ol className='divide-y'>
            {shown.map((s, i) => {
              const name = nameOf(s.userId, s.user)
              return (
                <li key={s.userId} className='flex items-center gap-3 px-4 py-2.5 text-sm'>
                  <span className='w-6 shrink-0 text-end font-semibold tabular-nums'>{i + 1}</span>
                  <UserAvatar src={s.user?.avatar} name={name} />
                  <span className='grid min-w-0 flex-1'>
                    <span className='truncate font-medium' title={name}>{name}</span>
                    <span className='text-xs text-muted-foreground'>Record de {weeksOf(s.best)}, {n(s.total)} finie{s.total > 1 ? 's' : ''} en tout</span>
                  </span>
                  <span className='shrink-0 tabular-nums'>{weeksOf(s.streak)}</span>
                </li>
              )
            })}
          </ol>
          {streaks.length > SHORT_LIST && <div className='border-t px-4 py-2'><Button size='sm' variant='ghost' aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Réduire la liste' : `Voir les ${streaks.length}`}</Button></div>}
        </>
      )}
    </Section>
  )
}

function History({ history }: { history: State['history'] }) {
  const [all, setAll] = useState(false)
  const shown = all ? history : history.slice(0, 4)
  return (
    <Section title='Semaines passées'>
      {!history.length ? <EmptyState title='Pas encore de semaine terminée' icon={ListChecks} /> : (
        <>
          <ul className='divide-y'>
            {shown.map((w) => (
              <li key={w.startsAt} className='grid grid-cols-[minmax(0,1fr)] gap-1 px-4 py-3 text-sm'>
                <span className='flex flex-wrap items-baseline justify-between gap-x-4'>
                  <span className='font-medium'>Semaine du {shortDay(w.startsAt)}</span>
                  <span className='text-muted-foreground'>{w.finished ? `${n(w.finished)} ${w.finished > 1 ? 'ont' : 'a'} tout fini` : 'Personne n’a tout fini'}</span>
                </span>
                <span className='text-muted-foreground [overflow-wrap:anywhere]'>{w.texts.join(' · ')}</span>
              </li>
            ))}
          </ul>
          {history.length > 4 && <div className='border-t px-4 py-2'><Button size='sm' variant='ghost' aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Réduire la liste' : `Voir les ${history.length} semaines`}</Button></div>}
        </>
      )}
    </Section>
  )
}

function Settings({ config: c, guild, metrics, manage, onChange }: { config: Config; guild: GuildData; metrics: Metric[]; manage: boolean; onChange: (config: Config) => void }) {
  const set = (patch: Partial<Config>) => onChange({ ...c, ...patch })
  const setReward = (i: number, patch: Partial<Config['streakRewards'][number]>) => set({ streakRewards: c.streakRewards.map((r, k) => (k === i ? { ...r, ...patch } : r)) })
  // Never offered: above the bot, or carrying staff permissions (the bot refuses them too)
  const givable = guild.roles.filter((r) => r.id !== guild.id && r.editable && !r.dangerous)
  const mentionable = guild.roles.filter((r) => r.id !== guild.id)

  const roleSelect = (label: string, value: string | null, roles: Role[], onPick: (id: string | null) => void, noneLabel?: string) => (
    <Select value={value || (noneLabel ? NONE : '')} disabled={!manage} onValueChange={(v) => { if (v) onPick(v === NONE ? null : v) }}>
      <SelectTrigger aria-label={label}><SelectValue placeholder='Choisir un rôle' /></SelectTrigger>
      <SelectContent>
        {noneLabel && <SelectItem value={NONE}>{noneLabel}</SelectItem>}
        {value && !roles.some((r) => r.id === value) && <SelectItem value={value} disabled>{guild.roles.some((r) => r.id === value) ? `@${guild.roles.find((r) => r.id === value)!.name} (ne peut plus être donné)` : 'Rôle supprimé'}</SelectItem>}
        {roles.map((r) => <SelectItem key={r.id} value={r.id}>@{r.name}</SelectItem>)}
      </SelectContent>
    </Select>
  )

  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
      <Section title='Le message de la semaine' actions={<label className='flex items-center gap-2 text-sm'><Switch checked={c.enabled} disabled={!manage} onCheckedChange={(enabled) => set({ enabled })} /> {c.enabled ? 'Quêtes allumées' : 'Quêtes arrêtées'}</label>}>
        <div className='grid grid-cols-[minmax(0,1fr)] gap-4 p-4 sm:grid-cols-2'>
          <div className={`grid content-start gap-1.5 ${FILL}`}>
            <Label>Salon des quêtes</Label>
            <ChannelSelect channels={guild.channels ?? []} value={c.channelId} disabled={!manage} onChange={(channelId) => set({ channelId })} label='Salon des quêtes' noneLabel='Choisir un salon' />
          </div>
          <div className={`grid content-start gap-1.5 ${FILL}`}>
            <Label>Rôle prévenu chaque lundi</Label>
            {roleSelect('Rôle prévenu chaque lundi', c.pingRoleId, mentionable, (pingRoleId) => set({ pingRoleId }), 'Personne')}
          </div>
          <div className={`grid content-start gap-1.5 ${FILL}`}>
            <Label>Activité Discord comptée</Label>
            <Select value={c.scope} disabled={!manage} onValueChange={(v) => set({ scope: v as Config['scope'] })}>
              <SelectTrigger aria-label='Activité Discord comptée'><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value='guild'>Sur ce serveur</SelectItem><SelectItem value='network'>Sur tout le réseau</SelectItem></SelectContent>
            </Select>
          </div>
          <div className='grid content-start gap-1.5'><Label htmlFor='qt-color'>Couleur du message</Label><ColorPicker id='qt-color' value={c.color} disabled={!manage} onChange={(color) => set({ color })} /></div>
        </div>
      </Section>

      <Pool config={c} metrics={metrics} manage={manage} onChange={set} />

      <Section title='Récompenses' description='Les rôles de staff ou placés au-dessus du bot ne peuvent pas être donnés.'>
        <div className='grid grid-cols-[minmax(0,1fr)] gap-6 p-4'>
          <div className={`grid gap-1.5 sm:max-w-sm ${FILL}`}>
            <Label>Rôle de la semaine</Label>
            {roleSelect('Rôle de la semaine', c.weeklyRoleId, givable, (weeklyRoleId) => set({ weeklyRoleId }), 'Aucun')}
            <p className='text-xs text-muted-foreground'>Pour ceux qui finissent toutes les quêtes de la semaine.</p>
          </div>
          <div className='grid grid-cols-[minmax(0,1fr)] gap-3'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <span className='text-sm font-medium'>Rôles selon la longueur de la série</span>
              {manage && c.streakRewards.length < MAX_REWARDS && <Button size='sm' variant='outline' onClick={() => set({ streakRewards: [...c.streakRewards, { weeks: Math.max(1, ...c.streakRewards.map((r) => r.weeks)) + 1, roleId: '' }] })}><Plus /> Ajouter un rôle</Button>}
            </div>
            {!c.streakRewards.length && <p className='text-sm text-muted-foreground'>Aucun rôle pour l’instant. Un rôle à 4 semaines donne une bonne raison de continuer.</p>}
            {c.streakRewards.map((r, i) => (
              <div key={i} className='grid grid-cols-[7rem_minmax(0,1fr)_auto] items-end gap-2 sm:max-w-xl'>
                <div className='grid gap-1.5'><Label htmlFor={`qt-weeks-${i}`}>Semaines</Label><Input id={`qt-weeks-${i}`} type='number' min={1} max={104} value={r.weeks || ''} disabled={!manage} onChange={(e) => setReward(i, { weeks: Math.floor(Number(e.target.value)) || 0 })} /></div>
                <div className={`grid gap-1.5 ${FILL}`}><Label>Rôle</Label>{roleSelect(`Rôle pour ${weeksOf(r.weeks)}`, r.roleId, givable, (roleId) => set({ streakRewards: c.streakRewards.map((x, k) => (k === i ? { ...x, roleId: roleId ?? '' } : x)) }))}</div>
                {manage && <Button size='icon' variant='danger-ghost' aria-label={`Retirer le rôle pour ${weeksOf(r.weeks)}`} onClick={() => set({ streakRewards: c.streakRewards.filter((_, k) => k !== i) })}><X /></Button>}
              </div>
            ))}
          </div>
          <label className='flex items-center gap-2 text-sm'><Switch checked={c.excuseAbsences} disabled={!manage} onCheckedChange={(excuseAbsences) => set({ excuseAbsences })} /> Une absence déclarée ne casse pas la série</label>
        </div>
      </Section>
    </div>
  )
}

function Pool({ config: c, metrics, manage, onChange }: { config: Config; metrics: Metric[]; manage: boolean; onChange: (patch: Partial<Config>) => void }) {
  const known = new Map(metrics.map((m) => [m.key, m]))
  const left = metrics.filter((m) => !c.pool.some((q) => q.key === m.key))
  const groups = [...new Set(left.map((m) => m.group))]
  const setQuest = (key: string, patch: Partial<Quest>) => onChange({ pool: c.pool.map((q) => (q.key === key ? { ...q, ...patch } : q)) })
  const add = (key: string) => {
    const metric = known.get(key)
    if (metric) onChange({ pool: [...c.pool, { key, target: metric.suggested, label: '' }] })
  }
  return (
    <Section title={`Liste des quêtes (${c.pool.length} sur ${MAX_POOL} max)`} description='Le bot pioche dedans chaque lundi. Un changement compte à partir du prochain tirage.'>
      <div className='grid grid-cols-[minmax(0,1fr)] gap-1.5 p-4 sm:max-w-xs'>
        <Label htmlFor='qt-count'>Quêtes tirées chaque semaine</Label>
        <Select value={String(c.count)} disabled={!manage} onValueChange={(v) => onChange({ count: Number(v) })}>
          <SelectTrigger id='qt-count' className='w-full'><SelectValue /></SelectTrigger>
          <SelectContent>{[1, 2, 3, 4, 5].map((v) => <SelectItem key={v} value={String(v)}>{v}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {c.pool.length > 0 && c.pool.length <= c.count && (
        <p className='border-t px-4 py-3 text-sm text-muted-foreground'>{c.pool.length < c.count ? `Il n’y a que ${c.pool.length} quête${c.pool.length > 1 ? 's' : ''} dans la liste, moins que les ${c.count} à tirer.` : 'Toutes les quêtes sont tirées chaque semaine.'} Ajoutes-en pour que ça change d’une semaine à l’autre.</p>
      )}
      {c.pool.some((q) => isMiniGame(q.key)) && <p className='border-t px-4 py-3 text-sm text-muted-foreground'>Les quêtes de mini-jeux sont tirées seulement si le serveur a un salon de mini-jeux.</p>}
      {!c.pool.length ? <EmptyState title='La liste est vide' icon={ListChecks}>Ajoute quelques quêtes pour que le bot ait de quoi tirer.</EmptyState> : (
        <ul className='divide-y border-t'>
          {c.pool.map((q, i) => {
            const metric = known.get(q.key)
            const text = phraseOf(q, metric)
            return (
              <li key={q.key} className='grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-3 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] lg:gap-x-6'>
                <div className='grid min-w-0 content-center gap-0.5'>
                  <span className='font-medium [overflow-wrap:anywhere]'>{text}</span>
                  {!metric
                    ? <span className='flex flex-wrap items-center gap-2 text-xs text-muted-foreground'><Pill tone='warning'>Plus disponible</Pill> Le bot ne sait plus compter cette activité : retire cette quête.</span>
                    : q.label.trim() && <span className='text-xs text-muted-foreground'>Compte : {metric.label}</span>}
                </div>
                {manage && <Button size='icon' variant='danger-ghost' className='lg:col-start-3 lg:row-start-1 lg:self-end' aria-label={`Retirer la quête ${text}`} onClick={() => onChange({ pool: c.pool.filter((x) => x.key !== q.key) })}><X /></Button>}
                {manage && metric && (
                  <div className='col-span-2 grid grid-cols-[8rem_minmax(0,1fr)] gap-3 lg:col-span-1 lg:col-start-2 lg:row-start-1'>
                    <div className='grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5'>
                      <Label htmlFor={`qt-target-${i}`} className='text-xs text-muted-foreground'><span className='truncate'>Objectif{metric.unit ? ` (${metric.unit})` : ''}</span></Label>
                      <Input id={`qt-target-${i}`} type='number' min={0} step='any' value={q.target || ''} aria-invalid={!(q.target > 0)} onChange={(e) => setQuest(q.key, { target: Number(e.target.value) || 0 })} />
                    </div>
                    <div className='grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5'>
                      <Label htmlFor={`qt-label-${i}`} className='text-xs text-muted-foreground'><span className='truncate'>Autre texte (facultatif)</span></Label>
                      <Input id={`qt-label-${i}`} maxLength={100} value={q.label} placeholder={fill(metric, q.target)} onChange={(e) => setQuest(q.key, { label: e.target.value })} />
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {manage && c.pool.length < MAX_POOL && left.length > 0 && (
        <div className='border-t p-4'><div className={`sm:max-w-sm ${FILL}`}>
          <Select value='' onValueChange={add}>
            <SelectTrigger aria-label='Ajouter une quête'><SelectValue placeholder='Ajouter une quête…' /></SelectTrigger>
            <SelectContent>
              {groups.map((group) => (
                <SelectGroup key={group}>
                  <SelectLabel>{group}</SelectLabel>
                  {left.filter((m) => m.group === group).map((m) => <SelectItem key={m.key} value={m.key}>{m.label}</SelectItem>)}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </div></div>
      )}
    </Section>
  )
}
