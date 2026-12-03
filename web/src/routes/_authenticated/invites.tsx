import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Gift, Pencil, Plus, RotateCcw, Trophy, UserPlus } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import type { Channel } from '@/lib/types'
import { cn } from '@/lib/utils'
import { dateTime } from '@/lib/format'
import { useMe } from '@/hooks/use-me'
import { Page, Section, EmptyState, Pill, GuildIcon, Notice, UserAvatar } from '@/components/app/ui'
import { SaveBar, useConfirm } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toLocalInput } from '@/features/announcements/schedule-editor'

export const Route = createFileRoute('/_authenticated/invites')({
  component: InvitesPage,
})

type Named = { name: string; avatar: string | null } | null
type Kind = 'all' | 'month' | 'contest'
type Config = {
  enabled: boolean; channelId: string | null; announceChannelId: string | null
  rules: { mustStay: boolean; minAccountAgeDays: number; minStayHours: number; ignoreRejoins: boolean; ignoreBots: boolean; playBonus: { enabled: boolean; minutes: number } }
  excludedRoleIds: string[]
  monthly: { announce: boolean; winners: number; prize: string }
}
type Entry = { userId: string; count: number; people: number; doubled: number; pending: number; rejected: number; rank: number | null; user: Named }
type Contest = {
  id: number; kind: 'contest' | 'month'; name: string; prize: string; startsAt: number; endsAt: number; winnersCount: number; channelId: string | null
  state: 'scheduled' | 'running' | 'ended' | 'cancelled'; results: { userId: string; count: number; user: Named }[]; endedAt: number | null
}
type Board = { kind: Kind; from: number; to: number | null; label: string | null; contest: Contest | null; entries: Entry[] }
type GuildData = { id: string; name: string; icon: string | null; enabled: boolean; channels: Channel[]; roles: { id: string; name: string; color: string }[] }
type Details = { config: Config; boards: { all: Board; month: Board; contest: Board | null }; contests: Contest[] }
type Invitee = { userId: string; joinedAt: number; leftAt: number | null; counts: boolean; doubled: boolean; reason: string | null; reasonLabel: string | null; user: Named }
type ContestDraft = { id?: number; name: string; prize: string; startsAt: number | null; endsAt: number; winnersCount: number; channelId: string | null }

const NONE = 'none'
const nameOf = (user: Named, id: string) => user?.name ?? `Membre ${id.slice(-4)}`
const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`
const STATE: Record<Contest['state'], { label: string; tone: 'info' | 'success' | 'neutral' | 'danger' }> = {
  scheduled: { label: 'Prévu', tone: 'info' },
  running: { label: 'En cours', tone: 'success' },
  ended: { label: 'Terminé', tone: 'neutral' },
  cancelled: { label: 'Annulé', tone: 'danger' },
}

function InvitesPage() {
  const { data, isLoading } = useQuery({ queryKey: ['invites'], queryFn: () => api<{ guilds: GuildData[] }>('/invites') })
  const [selected, setSelected] = useState<string | null>(null)
  const guild = data?.guilds.find((g) => g.id === selected) ?? data?.guilds[0]

  return (
    <Page
      title='Invitations'
      description='Qui fait venir du monde sur le serveur. Chaque membre crée son lien avec /invitation creer, le classement compte les arrivées qui respectent tes règles, et un concours désigne les gagnants à la date choisie.'
    >
      {isLoading && <Skeleton className='h-96 w-full' />}
      {data && !guild && <EmptyState title='Aucun serveur' icon={UserPlus}>Le bot n’est présent sur aucun serveur actif du réseau.</EmptyState>}
      {data && guild && (
        <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
          {data.guilds.length > 1 && (
            <nav aria-label='Serveurs' className='flex gap-2 overflow-x-auto pb-1'>
              {data.guilds.map((g) => (
                <button key={g.id} type='button' onClick={() => setSelected(g.id)} aria-current={g.id === guild.id ? 'page' : undefined} className='flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors hover:bg-accent aria-[current=page]:border-primary aria-[current=page]:bg-primary/10'>
                  <GuildIcon src={g.icon} name={g.name} className='size-5' />{g.name}
                  {g.enabled && <span className='size-1.5 rounded-full bg-success' aria-label='classement actif' />}
                </button>
              ))}
            </nav>
          )}
          <GuildView key={guild.id} guild={guild} />
        </div>
      )}
    </Page>
  )
}

function GuildView({ guild }: { guild: GuildData }) {
  const { can } = useMe()
  const manage = can('invites.manage')
  const qc = useQueryClient()
  const { data, isLoading } = useQuery({ queryKey: ['invites', guild.id], queryFn: () => api<Details>(`/invites/${guild.id}`), refetchInterval: 60_000 })
  const refresh = () => { qc.invalidateQueries({ queryKey: ['invites'] }) }
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api(`/invites/${guild.id}/config`, { method: 'PUT', body: { ...data!.config, enabled } }),
    onSuccess: (_, enabled) => { toast.success(enabled ? 'Classement activé' : 'Classement désactivé'); refresh() },
  })
  if (isLoading || !data) return <Skeleton className='h-96 w-full' />
  const open = data.contests.find((c) => c.kind === 'contest' && (c.state === 'running' || c.state === 'scheduled')) ?? null

  return (
    <>
      <div className='flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4'>
        <div className='min-w-0 flex-1'>
          <p className='font-display text-lg font-semibold'>Classement des invitations {data.config.enabled ? <Pill tone='success' className='ms-1 align-middle'>Actif</Pill> : <Pill tone='neutral' className='ms-1 align-middle'>Arrêté</Pill>}</p>
          <p className='text-sm text-muted-foreground'>{data.config.enabled ? 'Les membres peuvent créer leur lien et voir le classement.' : 'Arrêté : la commande /invitation répond que le classement n’est pas activé. Les arrivées restent notées, rien n’est perdu.'}</p>
        </div>
        {manage && <Switch aria-label='Activer le classement' checked={data.config.enabled} disabled={toggle.isPending} onCheckedChange={(on) => toggle.mutate(on)} />}
      </div>

      <Tabs defaultValue='board'>
        <TabsList className='h-auto flex-wrap [&>button]:h-8 [&>button]:flex-none'>
          <TabsTrigger value='board'>Classement</TabsTrigger>
          <TabsTrigger value='contests'>Concours{open ? ' (1)' : ''}</TabsTrigger>
          {manage && <TabsTrigger value='settings'>Règles et réglages</TabsTrigger>}
        </TabsList>
        <TabsContent value='board' className='mt-4'><Boards guild={guild} data={data} manage={manage} onChanged={refresh} /></TabsContent>
        <TabsContent value='contests' className='mt-4'><Contests guild={guild} data={data} open={open} manage={manage} onChanged={refresh} /></TabsContent>
        {manage && <TabsContent value='settings' className='mt-4'><Settings guild={guild} config={data.config} onSaved={refresh} /></TabsContent>}
      </Tabs>
    </>
  )
}

// --- Rankings ---------------------------------------------------------------------------------

function Boards({ guild, data, manage, onChanged }: { guild: GuildData; data: Details; manage: boolean; onChanged: () => void }) {
  const [kind, setKind] = useState<Kind>(data.boards.contest ? 'contest' : 'all')
  const [inviter, setInviter] = useState<Entry | null>(null)
  const { confirm, dialog } = useConfirm()
  const board = data.boards[kind] ?? data.boards.all
  const ranked = board.entries.filter((e) => e.count > 0)
  const others = board.entries.filter((e) => e.count === 0)
  const reset = useMutation({ mutationFn: () => api(`/invites/${guild.id}/reset`, { method: 'POST' }), onSuccess: () => { toast.success('Classement remis à zéro'); onChanged() } })
  const askReset = async () => {
    if (await confirm({ title: 'Remettre le classement à zéro ?', desc: 'Le classement « depuis toujours » repart de maintenant pour tout le monde. Le classement du mois et le concours en cours ne changent pas, et les arrivées restent enregistrées.', confirmText: 'Remettre à zéro', destructive: true })) reset.mutate()
  }
  const kinds: { value: Kind; label: string }[] = [{ value: 'all', label: 'Depuis toujours' }, { value: 'month', label: 'Ce mois-ci' }, ...(data.boards.contest ? [{ value: 'contest' as Kind, label: 'Concours' }] : [])]

  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-4'>
      <div className='flex flex-wrap items-center gap-2'>
        <div role='group' aria-label='Classement affiché' className='flex flex-wrap gap-1'>
          {kinds.map((k) => <button key={k.value} type='button' aria-pressed={board.kind === k.value} onClick={() => setKind(k.value)} className='h-8 rounded-md border px-3 text-sm text-muted-foreground transition-colors hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary/15 aria-pressed:text-primary'>{k.label}</button>)}
        </div>
        <p className='text-sm text-muted-foreground'>
          {board.kind === 'contest' && board.contest ? `${board.contest.name}, jusqu’au ${dateTime(board.contest.endsAt)}` : board.kind === 'month' ? board.label : board.from ? `Depuis la remise à zéro du ${dateTime(board.from)}` : 'Depuis que le bot note les arrivées'}
        </p>
        {manage && board.kind === 'all' && <Button size='sm' variant='outline' className='ms-auto' loading={reset.isPending} onClick={askReset}><RotateCcw /> Remettre à zéro</Button>}
      </div>

      {!ranked.length ? (
        <Section title='Classement'><EmptyState title='Personne au classement' icon={Trophy}>Aucune invitation ne compte encore sur cette période. Les membres créent leur lien avec /invitation creer.</EmptyState></Section>
      ) : (
        <>
          <ol className='grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-3'>
            {ranked.slice(0, 3).map((e, i) => (
              <li key={e.userId}>
                <button type='button' onClick={() => setInviter(e)} className={cn('flex w-full items-center gap-3 rounded-xl border bg-card p-4 text-start transition-colors hover:bg-accent/40', i === 0 && 'brackets border-primary/50')}>
                  <span className={cn('font-display text-4xl leading-none font-bold tabular-nums', i === 0 ? 'text-primary' : 'text-muted-foreground')}>{i + 1}</span>
                  <UserAvatar src={e.user?.avatar} name={nameOf(e.user, e.userId)} className='size-11' />
                  <span className='min-w-0 flex-1'>
                    <span className='block truncate font-medium'>{nameOf(e.user, e.userId)}</span>
                    <span className='block text-sm text-muted-foreground'>{plural(e.count, 'point')}{e.doubled > 0 ? `, ${plural(e.people, 'invité')} dont ${e.doubled} en jeu` : ''}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
          {ranked.length > 3 && (
            <ol start={4} className='divide-y rounded-xl border bg-card'>
              {ranked.slice(3).map((e) => <EntryRow key={e.userId} entry={e} onOpen={() => setInviter(e)} />)}
            </ol>
          )}
        </>
      )}
      {others.length > 0 && (
        <Section title='Sans invitation comptée' description='Ils ont fait venir quelqu’un, mais aucune arrivée ne respecte les règles pour l’instant.'>
          <ul className='divide-y'>{others.map((e) => <EntryRow key={e.userId} entry={e} onOpen={() => setInviter(e)} />)}</ul>
        </Section>
      )}
      {inviter && <InviteesDialog guildId={guild.id} kind={board.kind} entry={inviter} onClose={() => setInviter(null)} />}
      {dialog}
    </div>
  )
}

function EntryRow({ entry: e, onOpen }: { entry: Entry; onOpen: () => void }) {
  return (
    <li>
      <button type='button' onClick={onOpen} className='flex w-full items-center gap-3 px-4 py-2.5 text-start transition-colors hover:bg-accent/40'>
        <span className='w-7 text-sm text-muted-foreground tabular-nums'>{e.rank ?? ''}</span>
        <UserAvatar src={e.user?.avatar} name={nameOf(e.user, e.userId)} className='size-7' />
        <span className='min-w-0 flex-1 truncate text-sm'>{nameOf(e.user, e.userId)}</span>
        {e.doubled > 0 && <Pill tone='accent'>{e.doubled} ×2</Pill>}
        {e.pending > 0 && <Pill tone='info'>{e.pending} en attente</Pill>}
        {e.rejected > 0 && <Pill tone='neutral'>{plural(e.rejected, 'refusée')}</Pill>}
        <span className='w-10 text-end font-medium tabular-nums'>{e.count}</span>
      </button>
    </li>
  )
}

function InviteesDialog({ guildId, kind, entry, onClose }: { guildId: string; kind: Kind; entry: Entry; onClose: () => void }) {
  const { data } = useQuery({ queryKey: ['invites', guildId, 'inviter', entry.userId, kind], queryFn: () => api<{ invitees: Invitee[] }>(`/invites/${guildId}/inviters/${entry.userId}?kind=${kind}`) })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className='max-h-[90vh] overflow-x-hidden overflow-y-auto sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>Invités de {nameOf(entry.user, entry.userId)}</DialogTitle>
          <DialogDescription>{plural(entry.count, 'point')} sur cette période pour {plural(entry.people, 'invité')}. Chaque arrivée est jugée avec les règles actuelles.</DialogDescription>
        </DialogHeader>
        {!data ? <Skeleton className='h-40 w-full' /> : !data.invitees.length ? <p className='text-sm text-muted-foreground'>Aucune arrivée sur cette période.</p> : (
          <ul className='divide-y'>
            {data.invitees.map((j, i) => (
              <li key={`${j.userId}-${i}`} className='flex items-center gap-3 py-2'>
                <UserAvatar src={j.user?.avatar} name={nameOf(j.user, j.userId)} className='size-7' />
                <span className='min-w-0 flex-1'>
                  <span className='block truncate text-sm'>{nameOf(j.user, j.userId)}</span>
                  <span className='block text-xs text-muted-foreground'>Arrivé le {dateTime(j.joinedAt)}{j.leftAt ? `, parti le ${dateTime(j.leftAt)}` : ''}</span>
                </span>
                {j.counts ? <Pill tone={j.doubled ? 'accent' : 'success'}>{j.doubled ? 'Compte double' : 'Compte'}</Pill> : <Pill tone={j.reason === 'pending' ? 'info' : 'neutral'}>{j.reasonLabel}</Pill>}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}

// --- Contests ---------------------------------------------------------------------------------

function Contests({ guild, data, open, manage, onChanged }: { guild: GuildData; data: Details; open: Contest | null; manage: boolean; onChanged: () => void }) {
  const [editing, setEditing] = useState<ContestDraft | null>(null)
  const { confirm, dialog } = useConfirm()
  const end = useMutation({ mutationFn: (id: number) => api(`/invites/contests/${id}/end`, { method: 'POST' }), onSuccess: () => { toast.success('Concours terminé, gagnants annoncés'); onChanged() } })
  const cancel = useMutation({ mutationFn: (id: number) => api(`/invites/contests/${id}/cancel`, { method: 'POST' }), onSuccess: () => { toast.success('Concours annulé'); onChanged() } })
  const past = data.contests.filter((c) => c !== open)
  const fresh = (): ContestDraft => ({ name: '', prize: '', startsAt: null, endsAt: Date.now() + 14 * 86_400_000, winnersCount: 1, channelId: data.config.announceChannelId })
  const leader = data.boards.contest?.entries.find((e) => e.count > 0)

  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-4'>
      {!data.config.enabled && <Notice tone='warning'>Le classement est arrêté sur ce serveur : active-le pour que les membres puissent créer leur lien et participer.</Notice>}
      {open ? (
        <section className='brackets grid gap-3 rounded-xl border border-primary/40 bg-card p-5'>
          <div className='flex flex-wrap items-start gap-3'>
            <div className='min-w-0 flex-1'>
              <h3 className='font-display text-xl font-semibold'>{open.name} <Pill tone={STATE[open.state].tone} className='ms-1 align-middle'>{STATE[open.state].label}</Pill></h3>
              <p className='text-sm text-muted-foreground'>Du {dateTime(open.startsAt)} au {dateTime(open.endsAt)}, {plural(open.winnersCount, 'gagnant')}</p>
            </div>
            {manage && (
              <div className='flex flex-wrap gap-2'>
                <Button size='sm' variant='outline' onClick={() => setEditing({ id: open.id, name: open.name, prize: open.prize, startsAt: open.startsAt, endsAt: open.endsAt, winnersCount: open.winnersCount, channelId: open.channelId })}><Pencil /> Modifier</Button>
                {open.state === 'running' && <Button size='sm' loading={end.isPending} onClick={async () => { if (await confirm({ title: `Terminer « ${open.name} » maintenant ?`, desc: 'Les gagnants sont désignés avec le classement actuel et annoncés dans le salon choisi.', confirmText: 'Terminer et annoncer' })) end.mutate(open.id) }}><Trophy /> Terminer maintenant</Button>}
                <Button size='sm' variant='danger-ghost' loading={cancel.isPending} onClick={async () => { if (await confirm({ title: `Annuler « ${open.name} » ?`, desc: 'Aucun gagnant ne sera désigné ni annoncé.', confirmText: 'Annuler le concours', cancelText: 'Garder', destructive: true })) cancel.mutate(open.id) }}>Annuler</Button>
              </div>
            )}
          </div>
          <p className='flex items-center gap-2'><Gift className='size-4 text-primary' /> {open.prize}</p>
          <p className='text-sm text-muted-foreground'>{open.state === 'scheduled' ? 'Annoncé dans le salon à son début.' : leader ? `En tête : ${nameOf(leader.user, leader.userId)} avec ${plural(leader.count, 'point')}.` : 'Personne n’a encore marqué de point.'}</p>
        </section>
      ) : (
        <Section title='Concours'>
          <EmptyState title='Aucun concours en cours' icon={Trophy}>Un concours compte les invitations entre deux dates, puis annonce les gagnants et te prévient pour remettre le lot.</EmptyState>
        </Section>
      )}
      {manage && !open && <div><Button onClick={() => setEditing(fresh())}><Plus /> Nouveau concours</Button></div>}

      {past.length > 0 && (
        <Section title='Résultats passés' description='Concours terminés et gagnants de chaque mois.'>
          <ul className='divide-y'>
            {past.map((c) => (
              <li key={c.id} className='grid gap-1.5 py-3'>
                <div className='flex flex-wrap items-center gap-2'>
                  <span className='font-medium'>{c.name}</span>
                  <Pill tone={STATE[c.state].tone}>{STATE[c.state].label}</Pill>
                  <span className='text-xs text-muted-foreground'>{dateTime(c.endedAt ?? c.endsAt)}</span>
                </div>
                {c.prize && <p className='text-sm text-muted-foreground'>Lot : {c.prize}</p>}
                {c.state === 'ended' && (c.results.length ? (
                  <ol className='flex flex-wrap gap-2'>
                    {c.results.slice(0, c.winnersCount).map((r, i) => <li key={r.userId}><Pill tone='accent'>{i + 1}. {nameOf(r.user, r.userId)} ({r.count})</Pill></li>)}
                  </ol>
                ) : <p className='text-sm text-muted-foreground'>Aucun gagnant.</p>)}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {editing && <ContestEditor key={editing.id ?? 'new'} guild={guild} draft={editing} onClose={() => setEditing(null)} onSaved={onChanged} />}
      {dialog}
    </div>
  )
}

function ChannelSelect({ id, value, channels, none, onChange }: { id: string; value: string | null; channels: Channel[]; none: string; onChange: (value: string | null) => void }) {
  return (
    <Select value={value ?? NONE} onValueChange={(v) => onChange(v === NONE ? null : v)}>
      <SelectTrigger id={id}><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{none}</SelectItem>
        {channels.map((c) => <SelectItem key={c.id} value={c.id}>#{c.name}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

function ContestEditor({ guild, draft, onClose, onSaved }: { guild: GuildData; draft: ContestDraft; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState(draft)
  const set = (patch: Partial<ContestDraft>) => setD((prev) => ({ ...prev, ...patch }))
  const save = useMutation({
    mutationFn: () => api(d.id ? `/invites/contests/${d.id}` : `/invites/${guild.id}/contests`, { method: d.id ? 'PUT' : 'POST', body: d }),
    onSuccess: () => { toast.success(d.id ? 'Concours modifié' : 'Concours créé'); onSaved(); onClose() },
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className='max-h-[90vh] overflow-x-hidden overflow-y-auto sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>{d.id ? 'Modifier le concours' : 'Nouveau concours'}</DialogTitle>
          <DialogDescription>Seules les arrivées entre le début et la fin comptent. Le bot annonce le début et les gagnants dans le salon choisi.</DialogDescription>
        </DialogHeader>
        <div className='grid gap-4'>
          <div className='grid gap-1.5'><Label htmlFor='c-name'>Nom</Label><Input id='c-name' value={d.name} maxLength={80} placeholder='Concours de Noël' onChange={(e) => set({ name: e.target.value })} /></div>
          <div className='grid gap-1.5'><Label htmlFor='c-prize'>Lot à gagner</Label><Input id='c-prize' value={d.prize} maxLength={200} placeholder='Un véhicule de la boutique' onChange={(e) => set({ prize: e.target.value })} /></div>
          <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='c-start'>Début</Label>
              <Input id='c-start' type='datetime-local' value={d.startsAt ? toLocalInput(d.startsAt) : ''} onChange={(e) => set({ startsAt: e.target.value ? new Date(e.target.value).getTime() : null })} />
              <p className='text-xs text-muted-foreground'>Vide : tout de suite.</p>
            </div>
            <div className='grid gap-1.5'><Label htmlFor='c-end'>Fin</Label><Input id='c-end' type='datetime-local' value={toLocalInput(d.endsAt)} onChange={(e) => e.target.value && set({ endsAt: new Date(e.target.value).getTime() })} /></div>
          </div>
          <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'><Label htmlFor='c-winners'>Nombre de gagnants</Label><Input id='c-winners' type='number' min={1} max={10} value={d.winnersCount} onChange={(e) => set({ winnersCount: Math.min(10, Math.max(1, Number(e.target.value) || 1)) })} /></div>
            <div className='grid gap-1.5'><Label htmlFor='c-channel'>Salon d’annonce</Label><ChannelSelect id='c-channel' value={d.channelId} channels={guild.channels} none='Celui des réglages' onChange={(channelId) => set({ channelId })} /></div>
          </div>
        </div>
        <DialogFooter>
          <Button variant='outline' onClick={onClose}>Annuler</Button>
          <Button loading={save.isPending} disabled={!d.name.trim() || !d.prize.trim()} onClick={() => save.mutate()}>{d.id ? 'Enregistrer' : 'Créer le concours'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// --- Rules and settings ------------------------------------------------------------------------

function Settings({ guild, config, onSaved }: { guild: GuildData; config: Config; onSaved: () => void }) {
  const [d, setD] = useState(config)
  const dirty = JSON.stringify(d) !== JSON.stringify(config)
  const rule = (patch: Partial<Config['rules']>) => setD((prev) => ({ ...prev, rules: { ...prev.rules, ...patch } }))
  const monthly = (patch: Partial<Config['monthly']>) => setD((prev) => ({ ...prev, monthly: { ...prev.monthly, ...patch } }))
  const save = useMutation({ mutationFn: () => api(`/invites/${guild.id}/config`, { method: 'PUT', body: d }), onSuccess: () => { toast.success('Réglages enregistrés'); onSaved() } })
  const number = (value: string, max: number) => Math.min(max, Math.max(0, Math.round(Number(value)) || 0))

  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-4'>
      <Section title='Quelles arrivées comptent' description='Les règles s’appliquent tout de suite à tout le classement : rien n’est effacé, chaque arrivée est rejugée. L’inviteur qui utilise son propre lien ne marque jamais de point.'>
        <div className='grid gap-4'>
          <label className='flex items-start gap-3 text-sm'><Switch checked={d.rules.mustStay} onCheckedChange={(mustStay) => rule({ mustStay })} /><span>L’invité doit être encore sur le serveur<span className='block text-xs text-muted-foreground'>Un départ retire le point à l’inviteur.</span></span></label>
          <label className='flex items-start gap-3 text-sm'><Switch checked={d.rules.ignoreRejoins} onCheckedChange={(ignoreRejoins) => rule({ ignoreRejoins })} /><span>Ignorer les anciens membres qui reviennent<span className='block text-xs text-muted-foreground'>Empêche de quitter puis revenir pour donner des points.</span></span></label>
          <label className='flex items-start gap-3 text-sm'><Switch checked={d.rules.ignoreBots} onCheckedChange={(ignoreBots) => rule({ ignoreBots })} /><span>Ignorer les bots</span></label>
          <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'>
              <Label htmlFor='r-age'>Âge minimum du compte Discord (jours)</Label>
              <Input id='r-age' type='number' min={0} max={365} value={d.rules.minAccountAgeDays} onChange={(e) => rule({ minAccountAgeDays: number(e.target.value, 365) })} />
              <p className='text-xs text-muted-foreground'>0 : pas de limite. Écarte les comptes créés pour tricher.</p>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='r-stay'>Présence minimum avant de compter (heures)</Label>
              <Input id='r-stay' type='number' min={0} max={720} value={d.rules.minStayHours} onChange={(e) => rule({ minStayHours: number(e.target.value, 720) })} />
              <p className='text-xs text-muted-foreground'>0 : compte dès l’arrivée. Sinon l’invitation reste « en attente ».</p>
            </div>
          </div>
          <label className='flex items-start gap-3 text-sm'><Switch checked={d.rules.playBonus.enabled} onCheckedChange={(enabled) => rule({ playBonus: { ...d.rules.playBonus, enabled } })} /><span>Doubler les points quand l’invité joue sur le serveur FiveM<span className='block text-xs text-muted-foreground'>L’invité doit avoir lié son Discord à son compte de jeu. Son invitation vaut alors 2 points au lieu de 1.</span></span></label>
          {d.rules.playBonus.enabled && (
            <div className='grid gap-1.5 sm:max-w-xs'>
              <Label htmlFor='r-play'>Temps de jeu minimum (minutes)</Label>
              <Input id='r-play' type='number' min={1} max={6000} value={d.rules.playBonus.minutes} onChange={(e) => rule({ playBonus: { ...d.rules.playBonus, minutes: Math.max(1, number(e.target.value, 6000)) } })} />
            </div>
          )}
          <div className='grid gap-2'>
            <Label>Rôles exclus du classement</Label>
            <div className='grid max-h-40 grid-cols-[minmax(0,1fr)] gap-1 overflow-y-auto rounded-lg border p-2 sm:grid-cols-2'>
              {guild.roles.map((r) => (
                <label key={r.id} className='flex items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-accent/40'>
                  <Checkbox checked={d.excludedRoleIds.includes(r.id)} onCheckedChange={(on) => setD((prev) => ({ ...prev, excludedRoleIds: on ? [...prev.excludedRoleIds, r.id] : prev.excludedRoleIds.filter((x) => x !== r.id) }))} />
                  <span className='truncate'>{r.name}</span>
                </label>
              ))}
            </div>
            <p className='text-xs text-muted-foreground'>Les membres qui ont un de ces rôles (le staff, par exemple) n’apparaissent pas et ne peuvent pas gagner.</p>
          </div>
        </div>
      </Section>

      <Section title='Salons'>
        <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>
          <div className='grid gap-1.5'>
            <Label htmlFor='s-invite'>Où mènent les liens perso</Label>
            <ChannelSelect id='s-invite' value={d.channelId} channels={guild.channels} none='Le bot choisit un salon' onChange={(channelId) => setD((prev) => ({ ...prev, channelId }))} />
            <p className='text-xs text-muted-foreground'>Le salon sur lequel arrive un nouveau membre.</p>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='s-announce'>Annonce des gagnants</Label>
            <ChannelSelect id='s-announce' value={d.announceChannelId} channels={guild.channels} none='Pas d’annonce' onChange={(announceChannelId) => setD((prev) => ({ ...prev, announceChannelId }))} />
          </div>
        </div>
      </Section>

      <Section title='Gagnants du mois' description='Le 1er de chaque mois, le bot annonce les premiers du mois écoulé et te prévient pour remettre le lot.'>
        <div className='grid gap-4'>
          <label className='flex items-center gap-3 text-sm'><Switch checked={d.monthly.announce} onCheckedChange={(announce) => monthly({ announce })} /> Annoncer les gagnants chaque mois</label>
          {d.monthly.announce && (
            <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[8rem_minmax(0,1fr)]'>
              <div className='grid gap-1.5'><Label htmlFor='m-winners'>Gagnants</Label><Input id='m-winners' type='number' min={1} max={10} value={d.monthly.winners} onChange={(e) => monthly({ winners: Math.max(1, number(e.target.value, 10)) })} /></div>
              <div className='grid gap-1.5'><Label htmlFor='m-prize'>Lot du mois</Label><Input id='m-prize' value={d.monthly.prize} maxLength={200} placeholder='Facultatif' onChange={(e) => monthly({ prize: e.target.value })} /></div>
            </div>
          )}
          {d.monthly.announce && !d.announceChannelId && <Notice tone='warning'>Choisis un salon d’annonce, sinon les gagnants ne sont visibles que sur cette page.</Notice>}
        </div>
      </Section>

      <Notice tone='info' title='Pour savoir qui a invité qui'>Le bot a besoin de la permission « Gérer le serveur » : sans elle, Discord ne lui dit pas quel lien a servi et les arrivées restent sans inviteur.</Notice>
      <SaveBar dirty={dirty} saving={save.isPending} onSave={() => save.mutate()} onCancel={() => setD(config)} />
    </div>
  )
}
