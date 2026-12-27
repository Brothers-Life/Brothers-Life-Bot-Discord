import { useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, BellRing, FlaskConical, KeyRound, Pencil, Plus, Radio, RotateCcw, Rss, Save, Smartphone, Square, Trash2, Tv } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import type { AnnouncementEmbed, AnnouncementTarget, AnnouncementTargetsPayload } from '@/lib/types'
import { ago, dateTime } from '@/lib/format'
import { useMe } from '@/hooks/use-me'
import { Page, Section, EmptyState, Pill, StatCards } from '@/components/app/ui'
import { UserPicker } from '@/components/app/user-picker'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { useConfirm } from '@/components/app/confirm'
import { TEST_LABEL, testConfirm } from '@/features/announcements/test-confirm'
import { DiscordPreview } from '@/features/announcements/discord-preview'
import { EMPTY_EMBED, EmbedFields, cleanEmbed } from '@/features/announcements/embed-editor'
import { TargetsEditor } from '@/features/announcements/targets-editor'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { MarkdownTextarea } from '@/components/app/markdown-toolbar'
import { DuplicateButton } from '@/components/app/duplicate-button'
import { copyOf } from '@/lib/utils'
import { FeedsSection } from '@/features/feeds/feeds-section'

export const Route = createFileRoute('/_authenticated/streams')({
  component: StreamsPage,
})

type Platform = 'twitch' | 'youtube' | 'kick' | 'tiktok'
type Payload = { content: string; embed: AnnouncementEmbed }
type Config = {
  lives: boolean; videos: boolean; shorts: boolean; requireWords: string[]; excludeWords: string[]; endAction: 'edit' | 'delete' | 'none'; watchButton: boolean; refresh: boolean
  liveRole: { userId: string | null; roleByGuild: Record<string, string> }
  // TikTok: name in the phone notification, hours before a live announced by hand is closed
  signalName: string; manualHours: number; untitled: boolean
  // null = same channels as the lives
  videoTargets: AnnouncementTarget[] | null; clipTargets: AnnouncementTarget[] | null
}
type Payloads = { live: Payload; video: Payload; clip: Payload }
type Kind = keyof Payloads
type Subscription = {
  id: number; platform: Platform; channel: string; displayName: string; targets: AnnouncementTarget[]; payloads: Payloads; config: Config; enabled: boolean
  state: { live: boolean; title: string | null; game: string | null; peakViewers: number; startedAt: number | null; lastVideoAt: number | null; checkedAt: number | null; error: string | null; data: { manual?: boolean } }
}
type Signal = { at: number; text: string | null; result: 'announced' | 'already' | 'filtered' | 'unknown' | 'failed' | 'other' | 'untitled' | 'ended' | 'offline' | 'waiting' | 'covered' | 'test'; channel: string | null }
type Euler = { hasKey: boolean; max: number | null; error: string | null; syncedAt: number | null; accounts: { channel: string; active: boolean; lastLiveAt: number | null; needsMember: boolean }[] }
type Tiklive = { hasKey: boolean; limit: number | null; error: string | null; checkedAt: number | null; every: number; accounts: { channel: string; live: boolean; error: string | null; euler: boolean }[] }
type History = { id: number; subscriptionId: number; displayName: string; platform: Platform; kind: 'live' | 'video' | 'short' | 'end' | 'test'; title: string | null; url: string | null; channels: number; at: number }
type Credentials = { twitch: { clientId: string; hasSecret: boolean }; kick: { clientId: string; hasSecret: boolean }; youtube: { hasApiKey: boolean } }
type Data = { subscriptions: Subscription[]; history: History[]; credentials: Credentials; defaults: Record<Platform, Payloads>; guilds: AnnouncementTargetsPayload; signals: Signal[]; signalUrl: string; euler: Euler; tiklive: Tiklive }

const PLATFORM: Record<Platform, { label: string; color: string; hint: string }> = {
  twitch: { label: 'Twitch', color: '#9146ff', hint: 'Nom de la chaîne (twitch.tv/…)' },
  youtube: { label: 'YouTube', color: '#ff0000', hint: '@nom de la chaîne ou identifiant UC…' },
  kick: { label: 'Kick', color: '#53fc18', hint: 'Nom de la chaîne (kick.com/…)' },
  tiktok: { label: 'TikTok', color: '#ff0050', hint: '@nom du compte (tiktok.com/@…)' },
}
const KIND: Record<History['kind'], string> = { live: '🔴 Live', video: '📺 Vidéo', short: '🎬 Clip ou Short', end: '⚫ Fin de live', test: '🧪 Test' }
const KINDS: Record<Platform, Kind[]> = { twitch: ['live', 'clip'], youtube: ['live', 'video', 'clip'], kick: ['live'], tiktok: ['live'] }
const clipLabel = (platform: Platform) => (platform === 'youtube' ? 'Shorts' : 'Clips')
const kindLabel = (kind: Kind, platform: Platform) => ({ live: 'Lives', video: 'Vidéos', clip: clipLabel(platform) })[kind]
const ENABLED: Record<Kind, 'lives' | 'videos' | 'shorts'> = { live: 'lives', video: 'videos', clip: 'shorts' }
const targetsOf = (s: Pick<Subscription, 'targets' | 'config'>, kind: Kind) => (kind === 'live' ? s.targets : s.config[`${kind}Targets`] ?? s.targets)
// The kinds a channel announces, with the channels they go to
const announced = (s: Pick<Subscription, 'targets' | 'config' | 'platform'>) => KINDS[s.platform].filter((k) => s.config[ENABLED[k]])
const salonCount = (s: Subscription) => new Set(announced(s).flatMap((k) => targetsOf(s, k).map((t) => t.channelId))).size
const withEmbed = (p: Payload): Payload => ({ ...p, embed: { ...EMPTY_EMBED, ...p.embed } })

const EMPTY_CONFIG: Config = { lives: true, videos: true, shorts: false, requireWords: [], excludeWords: [], endAction: 'edit', watchButton: true, refresh: true, liveRole: { userId: null, roleByGuild: {} }, signalName: '', manualHours: 4, untitled: false, videoTargets: null, clipTargets: null }

function PlatformBadge({ platform }: { platform: Platform }) {
  return <span className='rounded px-1.5 py-0.5 text-xs font-semibold text-white' style={{ background: PLATFORM[platform].color, color: platform === 'kick' ? '#000' : '#fff' }}>{PLATFORM[platform].label}</span>
}

function StreamsPage() {
  const { can } = useMe()
  const manage = can('notifications.manage')
  const qc = useQueryClient()
  const { data, dataUpdatedAt } = useQuery({ queryKey: ['streams'], queryFn: () => api<Data>('/streams'), refetchInterval: 30_000 })
  const [editing, setEditing] = useState<Partial<Subscription> | null>(null)
  const [deleting, setDeleting] = useState<Subscription | null>(null)
  const [tab, setTab] = useState('channels')
  const { confirm, dialog } = useConfirm()
  const refresh = () => qc.invalidateQueries({ queryKey: ['streams'] })
  const toggle = useMutation({ mutationFn: (s: Subscription) => api(`/streams/${s.id}`, { method: 'PUT', body: { enabled: !s.enabled } }), onSuccess: refresh })
  const test = useMutation({
    mutationFn: ({ s, kind }: { s: Subscription; kind: Kind }) => api<{ sent: number; total: number }>(`/streams/${s.id}/test?kind=${kind}`, { method: 'POST' }),
    onSuccess: (r) => { if (r.sent === r.total) toast.success('Essai envoyé, sans mention'); else toast.warning(`Essai envoyé dans ${r.sent} salon(s) sur ${r.total}`); refresh() },
  })
  const announce = useMutation({
    mutationFn: (s: Subscription) => api('/streams/live', { method: s.state.live ? 'DELETE' : 'POST', body: { channel: s.channel } }),
    onSuccess: (_, s) => { toast.success(s.state.live ? 'Live terminé' : 'Live annoncé'); refresh() },
  })
  const runAnnounce = async (s: Subscription) => {
    if (s.state.live || await confirm({ title: `Annoncer le live de ${s.displayName} ?`, desc: `Le message part maintenant dans ${salonCount(s)} salon(s), avec les mentions choisies.`, confirmText: 'Annoncer' })) announce.mutate(s)
  }
  const runTest = async (s: Subscription, kind: Kind) => {
    if (await confirm(testConfirm(targetsOf(s, kind), data?.guilds ?? [], `un exemple d’annonce (${kindLabel(kind, s.platform).toLowerCase()}) de ${s.displayName}`))) test.mutate({ s, kind })
  }
  const remove = useMutation({ mutationFn: (s: Subscription) => api(`/streams/${s.id}`, { method: 'DELETE', body: { confirm: true } }), onSuccess: () => { toast.success('Abonnement supprimé'); setDeleting(null); refresh() } })

  return (
    <Page
      title='Streams, vidéos et flux'
      description='Le bot annonce les lives Twitch, Kick, YouTube et TikTok, les clips Twitch, les vidéos et Shorts YouTube, les vidéos TikTok et les nouveautés de n’importe quel flux RSS. Lives, vidéos et clips peuvent aller dans des salons différents, avec leur propre message. Un live n’est annoncé qu’une fois : son message suit le live (titre, jeu, spectateurs, image) puis donne la durée, le pic et le lien du replay à la fin.'
      actions={manage && tab === 'channels' && <Button onClick={() => setEditing({})}><Plus /> Ajouter une chaîne</Button>}
    >
      {!data ? <Skeleton className='h-96 w-full' /> : (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className='h-auto flex-wrap [&>button]:h-8 [&>button]:flex-none'>
            <TabsTrigger value='channels'><Tv /> Chaînes (Twitch, Kick, YouTube, TikTok)</TabsTrigger>
            <TabsTrigger value='feeds'><Rss /> Flux RSS et TikTok</TabsTrigger>
          </TabsList>
          <TabsContent value='feeds' className='mt-4'>
            <FeedsSection guilds={data.guilds} manage={manage} />
          </TabsContent>
          <TabsContent value='channels' className='mt-4'>
            <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
              <StatCards items={[
                { label: 'Chaînes suivies', value: data.subscriptions.length, icon: Tv, tone: 'accent' },
                { label: 'En live maintenant', value: data.subscriptions.filter((s) => s.state.live).length, icon: Radio, tone: 'danger' },
                { label: 'Notifications (24 h)', value: data.history.filter((h) => h.kind !== 'end' && h.kind !== 'test' && dataUpdatedAt - h.at < 86_400_000).length, icon: BellRing, tone: 'info' },
                { label: 'Chaînes en erreur', value: data.subscriptions.filter((s) => s.state.error).length, icon: AlertTriangle, tone: data.subscriptions.some((s) => s.state.error) ? 'warning' : 'neutral' },
              ]} />
              <Section title={`${data.subscriptions.length} chaîne${data.subscriptions.length > 1 ? 's' : ''} suivie${data.subscriptions.length > 1 ? 's' : ''}`}>
                {!data.subscriptions.length ? <EmptyState title='Aucune chaîne suivie'>Ajoute une chaîne Twitch, YouTube, Kick ou un compte TikTok à annoncer.</EmptyState> : (
                  <ul className='divide-y'>
                    {data.subscriptions.map((s) => (
                      <li key={s.id} className='flex flex-wrap items-center gap-3 px-4 py-3'>
                        <span className='relative grid size-10 shrink-0 place-items-center rounded-full bg-muted'>
                          <Radio className='size-5' style={{ color: PLATFORM[s.platform].color }} />
                          {s.state.live && <span className='absolute -end-0.5 -top-0.5 size-3 animate-pulse rounded-full bg-destructive ring-2 ring-card' aria-label='En live' />}
                        </span>
                        <div className='min-w-52 flex-1'>
                          <div className='flex flex-wrap items-center gap-2 font-medium'>
                            {s.displayName} <PlatformBadge platform={s.platform} />
                            {s.state.live ? <Pill tone='danger'>En live{s.state.peakViewers ? ` · ${s.state.peakViewers} max` : ''}</Pill> : <Pill>Hors ligne</Pill>}
                            {!s.enabled && <Pill tone='warning'>En pause</Pill>}
                          </div>
                          <div className='truncate text-xs text-muted-foreground'>
                            {s.state.live && s.state.title ? `${s.state.title}${s.state.game ? ` · ${s.state.game}` : ''} · depuis ${ago(s.state.startedAt)}` : `${announced(s).map((k) => kindLabel(k, s.platform)).join(', ') || 'Rien à annoncer'} · ${salonCount(s)} salon(s)`}
                            {s.platform === 'youtube' && s.state.lastVideoAt ? ` · dernière vidéo ${ago(s.state.lastVideoAt)}` : ''}
                            {s.state.checkedAt ? ` · vérifié ${ago(s.state.checkedAt)}` : ' · pas encore vérifié'}
                          </div>
                          {s.state.error && <div className='text-xs text-destructive'>{s.state.error}</div>}
                        </div>
                        {manage && (
                          <div className='flex flex-wrap items-center gap-2'>
                            <Switch checked={s.enabled} onCheckedChange={() => toggle.mutate(s)} aria-label={`Activer ${s.displayName}`} />
                            {s.platform === 'tiktok' && s.config.lives && s.enabled && (!s.state.live || s.state.data.manual) && (
                              <Button size='sm' variant='outline' onClick={() => void runAnnounce(s)} disabled={announce.isPending}>{s.state.live ? <><Square /> Terminer le live</> : <><Radio /> Annoncer le live</>}</Button>
                            )}
                            {announced(s).length > 1 ? (
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild><Button size='sm' variant='outline' disabled={test.isPending}><FlaskConical /> {TEST_LABEL}</Button></DropdownMenuTrigger>
                                <DropdownMenuContent align='end'>
                                  {announced(s).map((k) => <DropdownMenuItem key={k} onSelect={() => void runTest(s, k)}>{kindLabel(k, s.platform)}</DropdownMenuItem>)}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            ) : (
                              <Button size='sm' variant='outline' onClick={() => void runTest(s, announced(s)[0] ?? 'live')} disabled={test.isPending || !targetsOf(s, announced(s)[0] ?? 'live').length}><FlaskConical /> {TEST_LABEL}</Button>
                            )}
                            <Button size='icon' variant='ghost' aria-label={`Modifier ${s.displayName}`} onClick={() => setEditing(s)}><Pencil /></Button>
                            <DuplicateButton name={s.displayName} onClick={() => setEditing(copyOf(s))} />
                            <Button size='icon' variant='danger-ghost' aria-label={`Supprimer ${s.displayName}`} onClick={() => setDeleting(s)}><Trash2 /></Button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              {manage && data.subscriptions.some((s) => s.platform === 'tiktok') && <TiktokRelay signals={data.signals} url={data.signalUrl} euler={data.euler} tiklive={data.tiklive} />}

              {manage && <CredentialsSection key={JSON.stringify(data.credentials)} credentials={data.credentials} />}

              <Section title='Historique'>
                {!data.history.length ? <EmptyState title='Rien d’envoyé pour l’instant' /> : (
                  <ul className='divide-y text-sm'>
                    {data.history.map((h) => (
                      <li key={h.id} className='flex flex-wrap items-center gap-2 px-4 py-2'>
                        <span className='w-28 shrink-0'>{KIND[h.kind]}</span>
                        <PlatformBadge platform={h.platform} />
                        <span className='font-medium'>{h.displayName}</span>
                        <span className='min-w-0 flex-1 truncate text-muted-foreground'>{h.url ? <a href={h.url} target='_blank' rel='noreferrer' className='hover:underline'>{h.title}</a> : h.title}</span>
                        <span className='text-xs text-muted-foreground'>{h.channels} salon(s) · {dateTime(h.at)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            </div>
          </TabsContent>
        </Tabs>
      )}
      {editing && data && <SubscriptionDialog initial={editing} guilds={data.guilds} defaults={data.defaults} onClose={() => { setEditing(null); refresh() }} />}
      <ConfirmDialog open={Boolean(deleting)} onOpenChange={(o) => !o && setDeleting(null)} title={`Ne plus suivre ${deleting?.displayName} ?`} desc='Les messages déjà envoyés restent sur Discord.' confirmText='Supprimer' destructive isLoading={remove.isPending} handleConfirm={() => deleting && remove.mutate(deleting)} />
      {dialog}
    </Page>
  )
}

const SIGNAL: Record<Signal['result'], { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  announced: { label: 'Live annoncé', tone: 'success' },
  already: { label: 'Déjà annoncé', tone: 'neutral' },
  filtered: { label: 'Bloqué par le filtre de mots', tone: 'warning' },
  unknown: { label: 'Aucun compte reconnu', tone: 'warning' },
  failed: { label: 'Envoi refusé par Discord', tone: 'danger' },
  other: { label: 'Pas une annonce de live', tone: 'neutral' },
  untitled: { label: 'Titre inconnu, membre Discord à choisir', tone: 'warning' },
  waiting: { label: 'En live, pas encore en jeu', tone: 'neutral' },
  ended: { label: 'Fin de live', tone: 'neutral' },
  offline: { label: 'Pas en live', tone: 'neutral' },
  covered: { label: 'Déjà suivi par TikLive', tone: 'neutral' },
  test: { label: 'Test bien reçu', tone: 'success' },
}

// TikLive API, an outside service with a free plan: the bot asks it who is live, with the title
function TikliveSetup({ tiklive }: { tiklive: Tiklive }) {
  const qc = useQueryClient()
  const [key, setKey] = useState('')
  const { confirm, dialog } = useConfirm()
  const refresh = () => qc.invalidateQueries({ queryKey: ['streams'] })
  const save = useMutation({
    mutationFn: (tikliveKey: string | null) => api('/streams/credentials', { method: 'PUT', body: { tikliveKey } }),
    onSuccess: (_, sent) => { toast.success(sent ? 'Clé acceptée, première vérification dans la minute' : 'Clé retirée'); setKey(''); void refresh(); if (sent) setTimeout(() => void refresh(), 75_000) },
  })
  const minutes = Math.max(1, Math.round(tiklive.every / 60_000))
  return (
    <div className='grid gap-3'>
      <h3 className='flex flex-wrap items-center gap-2 font-medium'><Radio className='size-4' /> Automatique et gratuit, avec TikLive
        {!tiklive.hasKey ? <Pill tone='warning'>À activer</Pill> : tiklive.error ? <Pill tone='danger'>En erreur</Pill> : tiklive.checkedAt ? <Pill tone='success'>Actif</Pill> : <Pill tone='neutral'>Première vérification…</Pill>}
      </h3>
      <p className='text-muted-foreground'>Le bot demande à ce service qui est en live, avec le titre, les hashtags et les spectateurs. Tes filtres de mots marchent donc normalement.</p>
      {!tiklive.hasKey && (
        <ol className='grid list-decimal gap-1.5 ps-5 text-muted-foreground'>
          <li>Crée un compte gratuit sur <a href='https://api.tiklive.eu' target='_blank' rel='noreferrer' className='text-foreground underline'>api.tiklive.eu</a> (sans carte).</li>
          <li>Dans son tableau de bord, crée une clé d’API et copie-la.</li>
          <li>Colle-la ici.</li>
        </ol>
      )}
      <form className='flex flex-wrap items-center gap-2' onSubmit={(e) => { e.preventDefault(); if (key.trim()) save.mutate(key.trim()) }}>
        <Input type='password' autoComplete='off' className='min-w-0 flex-1 basis-48' value={key} onChange={(e) => setKey(e.target.value)} placeholder={tiklive.hasKey ? '•••••••• (enregistrée)' : 'Clé d’API TikLive'} aria-label='Clé d’API TikLive' />
        <Button type='submit' disabled={!key.trim() || save.isPending}><KeyRound /> {tiklive.hasKey ? 'Remplacer' : 'Activer'}</Button>
        {tiklive.hasKey && <Button type='button' variant='danger-ghost' disabled={save.isPending} onClick={async () => { if (await confirm({ title: 'Retirer la clé TikLive ?', desc: 'Le bot ne demandera plus à TikLive qui est en live sur TikTok.', confirmText: 'Retirer', destructive: true })) save.mutate(null) }}>Retirer</Button>}
      </form>
      {tiklive.error && <p className='text-xs text-destructive'>{tiklive.error}</p>}
      {tiklive.hasKey && (
        <>
          <ul className='divide-y rounded-md border'>
            {tiklive.accounts.map((a) => (
              <li key={a.channel} className='flex flex-wrap items-center gap-2 px-3 py-2'><span className='min-w-0 flex-1 truncate'>@{a.channel}</span>{a.error && <Pill tone='warning'>{a.euler ? 'Suivi par Euler Stream' : 'Non suivi'}</Pill>}<Pill tone={a.live ? 'danger' : 'neutral'}>{a.live ? 'En live' : 'Hors ligne'}</Pill>{a.error && <span className='basis-full text-xs text-muted-foreground'>{a.error}</span>}</li>
            ))}
          </ul>
          <p className='text-xs text-muted-foreground'>Chaque compte est vérifié toutes les {minutes} min environ{tiklive.limit ? `, pour rester sous les ${tiklive.limit.toLocaleString('fr-FR')} requêtes par jour de ton offre` : ''}.{tiklive.checkedAt ? ` Dernière vérification ${ago(tiklive.checkedAt)}.` : ''}</p>
        </>
      )}
      {dialog}
    </div>
  )
}

// Euler Stream, an outside service with a free plan, calls the panel when an account goes live
function EulerSetup({ euler }: { euler: Euler }) {
  const qc = useQueryClient()
  const [key, setKey] = useState('')
  const { confirm, dialog } = useConfirm()
  const refresh = () => qc.invalidateQueries({ queryKey: ['streams'] })
  const save = useMutation({
    mutationFn: (eulerKey: string | null) => api('/streams/credentials', { method: 'PUT', body: { eulerKey } }),
    onSuccess: (_, sent) => { toast.success(sent ? 'Clé acceptée, les alertes se mettent en place' : 'Clé retirée'); setKey(''); void refresh(); if (sent) setTimeout(() => void refresh(), 8000) },
  })
  const test = useMutation({
    mutationFn: (channel: string) => api('/streams/euler/test', { method: 'POST', body: { channel } }),
    onSuccess: () => { toast.success('Test demandé : il doit apparaître dans les derniers signaux reçus'); setTimeout(() => void refresh(), 3000) },
  })
  const active = euler.accounts.filter((a) => a.active).length
  return (
    <div className='grid gap-3'>
      <h3 className='flex flex-wrap items-center gap-2 font-medium'><BellRing className='size-4' /> Euler Stream
        {euler.hasKey ? <Pill tone={active === euler.accounts.length && !euler.error ? 'success' : 'warning'}>{active} compte{active > 1 ? 's' : ''} surveillé{active > 1 ? 's' : ''} sur {euler.accounts.length}</Pill> : <Pill tone='warning'>À activer</Pill>}
      </h3>
      <p className='text-muted-foreground'>Ce service surveille les comptes TikTok et prévient le bot dès qu’un live commence. L’offre gratuite surveille {euler.max ?? 5} comptes.</p>
      {!euler.hasKey && (
        <ol className='grid list-decimal gap-1.5 ps-5 text-muted-foreground'>
          <li>Crée un compte gratuit sur <a href='https://www.eulerstream.com' target='_blank' rel='noreferrer' className='text-foreground underline'>eulerstream.com</a> (offre « Community », 0 $).</li>
          <li>Dans son tableau de bord, crée une clé d’API et copie-la.</li>
          <li>Colle-la ici. Le bot s’occupe du reste.</li>
        </ol>
      )}
      <form className='flex flex-wrap items-center gap-2' onSubmit={(e) => { e.preventDefault(); if (key.trim()) save.mutate(key.trim()) }}>
        <Input type='password' autoComplete='off' className='min-w-0 flex-1 basis-48' value={key} onChange={(e) => setKey(e.target.value)} placeholder={euler.hasKey ? '•••••••• (enregistrée)' : 'Clé d’API Euler Stream'} aria-label='Clé d’API Euler Stream' />
        <Button type='submit' disabled={!key.trim() || save.isPending}><KeyRound /> {euler.hasKey ? 'Remplacer' : 'Activer'}</Button>
        {euler.hasKey && <Button type='button' variant='danger-ghost' disabled={save.isPending} onClick={async () => { if (await confirm({ title: 'Retirer la clé Euler Stream ?', desc: 'Les lives TikTok ne seront plus annoncés automatiquement.', confirmText: 'Retirer', destructive: true })) save.mutate(null) }}>Retirer</Button>}
      </form>
      {euler.error && <p className='text-xs text-destructive'>{euler.error}</p>}
      {euler.hasKey && (
        <ul className='divide-y rounded-md border'>
          {euler.accounts.map((a) => (
            <li key={a.channel} className='flex flex-wrap items-center gap-2 px-3 py-2'>
              <span className='min-w-0 flex-1 truncate'>@{a.channel}</span>
              {a.lastLiveAt && <span className='text-xs text-muted-foreground'>dernier live {ago(a.lastLiveAt)}</span>}
              {a.needsMember && <Pill tone='warning'>Membre Discord à choisir</Pill>}
              {a.active ? <Button size='sm' variant='outline' disabled={test.isPending} onClick={() => test.mutate(a.channel)}><FlaskConical /> Tester</Button> : <Pill tone='warning'>En attente</Pill>}
            </li>
          ))}
        </ul>
      )}
      {dialog}
    </div>
  )
}

// TikTok no longer tells the bot who is live: an outside service, a phone or somebody with /live does
function TiktokRelay({ signals, url, euler, tiklive }: { signals: Signal[]; url: string; euler: Euler; tiklive: Tiklive }) {
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast.success('Copié'), () => toast.error('Copie impossible'))
  return (
    <Section title='Lives TikTok' description='TikTok ne laisse plus les bots voir qui est en live : le bot doit être prévenu autrement.'>
      <div className='grid grid-cols-[minmax(0,1fr)] gap-6 p-4 lg:grid-cols-2'>
        <div className='grid min-w-0 content-start gap-5 text-sm'>
          <TikliveSetup tiklive={tiklive} />
          <details open={!tiklive.hasKey && euler.hasKey}>
            <summary className='cursor-pointer font-medium'><BellRing className='me-2 inline size-4' />En secours : Euler Stream{euler.hasKey ? ' (activé)' : ''}</summary>
            <div className='mt-3'><EulerSetup euler={euler} /></div>
          </details>
          <div className='grid gap-1.5'>
            <h3 className='flex items-center gap-2 font-medium'><Radio className='size-4' /> À la main</h3>
            <p className='text-muted-foreground'>Le streamer tape <code>/live debut</code> sur Discord, puis <code>/live fin</code>. Relie d’abord son compte : crayon de la chaîne, membre Discord du streamer. Le staff a aussi le bouton « Annoncer le live » ci-dessus.</p>
          </div>
          <details>
            <summary className='cursor-pointer font-medium'><Smartphone className='me-2 inline size-4' />Avec un téléphone Android</summary>
            <ol className='mt-2 grid list-decimal gap-1.5 ps-5 text-muted-foreground'>
              <li>Dans TikTok, suis chaque streamer et active ses notifications de LIVE (la cloche de son profil).</li>
              <li>Crée une clé dans la page <Link to='/developer' className='text-foreground underline'>API</Link>, limitée à « Annoncer un live TikTok ».</li>
              <li>Installe MacroDroid et crée une macro. Déclencheur : notification reçue, application TikTok, texte contenant « LIVE ».</li>
              <li>Action : requête HTTP, méthode POST, vers l’adresse ci-dessous. Type de contenu <code>text/plain</code>, et dans le corps le titre puis le texte de la notification (menu « … » du champ).</li>
              <li>Ajoute l’en-tête <code>Authorization</code> avec la valeur <code>Bearer</code>, un espace, puis ta clé.</li>
              <li>Retire MacroDroid et TikTok de l’économie de batterie, sinon Android les endort.</li>
            </ol>
            <div className='mt-2 flex min-w-0 items-center gap-2'>
              <code className='min-w-0 flex-1 truncate rounded bg-muted px-2 py-1.5 text-xs'>{url}</code>
              <Button size='sm' variant='outline' onClick={() => copy(url)}>Copier</Button>
            </div>
          </details>
        </div>
        <div className='grid min-w-0 content-start gap-2 text-sm'>
          <h3 className='font-medium'>Derniers signaux reçus</h3>
          {!signals.length ? <EmptyState title='Rien reçu pour l’instant'>Le premier live signalé s’affichera ici, avec ce que le bot en a fait.</EmptyState> : (
            <ul className='divide-y rounded-md border'>
              {signals.map((s) => (
                <li key={s.at} className='grid gap-1 px-3 py-2'>
                  <div className='flex flex-wrap items-center gap-2'><Pill tone={SIGNAL[s.result].tone}>{SIGNAL[s.result].label}</Pill>{s.channel && <span>@{s.channel}</span>}<span className='text-xs text-muted-foreground'>{ago(s.at)}</span></div>
                  {s.text && <span className='break-words text-xs text-muted-foreground'>{s.text}</span>}
                </li>
              ))}
            </ul>
          )}
          <p className='text-xs text-muted-foreground'>« Aucun compte reconnu » : recopie le nom vu dans la notification dans la fiche de la chaîne. « Bloqué par le filtre » : le titre ne contient pas le mot demandé (par exemple #brotherslife). « Membre Discord à choisir » : le titre n’a pas été donné, et le bot ne sait pas qui regarder en jeu ; choisis le membre dans la fiche de la chaîne. « Pas encore en jeu » : l’annonce partira dès que le streamer sera connecté au serveur FiveM.</p>
        </div>
      </div>
    </Section>
  )
}

function CredentialsSection({ credentials: c }: { credentials: Credentials }) {
  const qc = useQueryClient()
  const [twitch, setTwitch] = useState({ clientId: c.twitch.clientId, clientSecret: '' })
  const [kick, setKick] = useState({ clientId: c.kick.clientId, clientSecret: '' })
  const [youtubeApiKey, setYoutubeApiKey] = useState('')
  const save = useMutation({
    mutationFn: () => api('/streams/credentials', { method: 'PUT', body: { twitch, kick, youtubeApiKey } }),
    onSuccess: () => {
      toast.success('Clés enregistrées')
      // Secrets are never shown again: drop them from the form once saved
      setTwitch((t) => ({ ...t, clientSecret: '' }))
      setKick((k) => ({ ...k, clientSecret: '' }))
      setYoutubeApiKey('')
      qc.invalidateQueries({ queryKey: ['streams'] })
    },
  })
  const secret = (has: boolean) => (has ? '•••••••• (enregistré, vide = inchangé)' : 'Secret')
  return (
    <Section
      title='Clés des plateformes'
      description='Twitch et Kick demandent une application développeur (ID client et secret). YouTube marche sans clé ; une clé API YouTube Data détecte les lives de façon plus fiable. Les secrets ne sont jamais réaffichés.'
      actions={<Button size='sm' onClick={() => save.mutate()} disabled={save.isPending}><KeyRound /> Enregistrer</Button>}
    >
      <div className='grid grid-cols-[minmax(0,1fr)] gap-5 p-4 lg:grid-cols-3'>
        <fieldset className='grid content-start gap-2'>
          <legend className='mb-1 flex items-center gap-2 text-sm font-medium'><PlatformBadge platform='twitch' /> dev.twitch.tv</legend>
          <Input value={twitch.clientId} onChange={(e) => setTwitch({ ...twitch, clientId: e.target.value })} placeholder='ID client' aria-label='ID client Twitch' />
          <Input type='password' autoComplete='off' value={twitch.clientSecret} onChange={(e) => setTwitch({ ...twitch, clientSecret: e.target.value })} placeholder={secret(c.twitch.hasSecret)} aria-label='Secret Twitch' />
        </fieldset>
        <fieldset className='grid content-start gap-2'>
          <legend className='mb-1 flex items-center gap-2 text-sm font-medium'><PlatformBadge platform='kick' /> kick.com/settings/developer</legend>
          <Input value={kick.clientId} onChange={(e) => setKick({ ...kick, clientId: e.target.value })} placeholder='ID client' aria-label='ID client Kick' />
          <Input type='password' autoComplete='off' value={kick.clientSecret} onChange={(e) => setKick({ ...kick, clientSecret: e.target.value })} placeholder={secret(c.kick.hasSecret)} aria-label='Secret Kick' />
        </fieldset>
        <fieldset className='grid content-start gap-2'>
          <legend className='mb-1 flex items-center gap-2 text-sm font-medium'><PlatformBadge platform='youtube' /> facultatif</legend>
          <Input type='password' autoComplete='off' value={youtubeApiKey} onChange={(e) => setYoutubeApiKey(e.target.value)} placeholder={c.youtube.hasApiKey ? '•••••••• (enregistrée, vide = inchangée)' : 'Clé API YouTube Data'} aria-label='Clé API YouTube' />
        </fieldset>
      </div>
    </Section>
  )
}

const WATCH: Record<Kind, string> = { live: 'Regarder le live', video: 'Voir la vidéo', clip: 'Voir le clip' }
const SAMPLE_IMAGE = 'https://static-cdn.jtvnw.net/ttv-static/404_preview-1280x720.jpg'
const SAMPLE_COVER = 'https://static-cdn.jtvnw.net/ttv-boxart/32982-285x380.jpg'

function PayloadEditor({ value, onChange, idPrefix, guilds, target, platform, kind, standard, button }: {
  value: Payload; onChange: (p: Payload) => void; idPrefix: string; guilds: AnnouncementTargetsPayload; target?: AnnouncementTarget
  platform: Platform; kind: Kind; standard: Payload; button: boolean
}) {
  const roles = new Map(guilds.flatMap((g) => g.roles.map((r) => [r.id, r.name] as const)))
  const { confirm, dialog } = useConfirm()
  // What the variables give in the preview
  const texts: Record<string, string> = {
    streamer: 'BRL_TV', 'chaine.nom': 'BRL_TV', title: 'Soirée RP sur le serveur', 'video.titre': 'Soirée RP sur le serveur', game: 'Grand Theft Auto V', viewers: '128',
    platform: PLATFORM[platform].label, started: 'il y a 12 minutes', 'clip.auteur': 'Un membre', url: 'https://twitch.tv', channel: 'https://twitch.tv', 'video.lien': 'https://twitch.tv', 'chaine.lien': 'https://twitch.tv',
  }
  const images: Record<string, string> = { thumbnail: SAMPLE_IMAGE, 'video.image': SAMPLE_IMAGE, avatar: '/favicon.png', 'chaine.avatar': '/favicon.png', 'game.image': SAMPLE_COVER }
  const sample = (t: string) => t.replace(/\{([a-z.]+)\}/gi, (match, key: string) => texts[key] ?? match)
  const picture = (src: string | null) => (src ? /^\{([a-z.]+)\}$/i.exec(src)?.[1] : undefined)
  const image = (src: string | null) => { const key = picture(src); return key ? images[key] ?? null : src }
  const changed = JSON.stringify({ ...value, embed: cleanEmbed(value.embed) }) !== JSON.stringify({ ...standard, embed: cleanEmbed({ ...EMPTY_EMBED, ...standard.embed }) })
  const reset = async () => {
    if (await confirm({ title: 'Remettre le message par défaut ?', desc: 'Le texte et l’embed de ce message sont remplacés par le modèle du bot (avatar, jeu, spectateurs, image du live). Rien n’est enregistré tant que tu ne cliques pas sur Enregistrer.', confirmText: 'Remettre par défaut' })) onChange({ ...standard, embed: { ...EMPTY_EMBED, ...standard.embed } })
  }
  const e = value.embed
  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]'>
      <div className='grid content-start gap-4'>
        <div className='grid gap-1.5'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <Label htmlFor={`${idPrefix}-content`}>Texte</Label>
            <Button type='button' size='sm' variant='outline' disabled={!changed} onClick={() => void reset()}><RotateCcw /> Message par défaut</Button>
          </div>
          <MarkdownTextarea id={`${idPrefix}-content`} rows={2} maxLength={2000} value={value.content} onChange={(ev) => onChange({ ...value, content: ev.target.value })} />
          <span className='text-xs text-muted-foreground'>
            Variables : {'{streamer} {title} {game} {viewers} {platform} {started}'} (début, en heure Discord){kind === 'clip' && platform === 'twitch' ? ' {clip.auteur}' : ''}. Liens : {'{url} {channel}'}. Images : {'{thumbnail}'} (image du live ou de la vidéo), {'{avatar}'} (photo de la chaîne), {'{game.image}'} (jaquette du jeu, sinon la photo de la chaîne). Aussi en français : {'{chaine.nom} {chaine.avatar} {chaine.lien} {video.titre} {video.lien} {video.image}'}, et celles du serveur : {'{server} {date} {time}'}. Une image ou un champ que la plateforme ne donne pas est simplement retiré.
          </span>
        </div>
        <EmbedFields embed={value.embed} onChange={(patch) => onChange({ ...value, embed: { ...value.embed, ...patch } })} idPrefix={idPrefix} />
      </div>
      <div className='lg:sticky lg:top-0 lg:self-start'>
        <DiscordPreview
          content={sample(value.content)}
          embed={{
            ...e, title: sample(e.title), description: sample(e.description), authorName: sample(e.authorName), footerText: sample(e.footerText),
            fields: e.fields.map((f) => ({ ...f, name: sample(f.name), value: sample(f.value) })),
            url: e.url ? 'https://twitch.tv' : null, imageUrl: image(e.imageUrl), thumbnailUrl: image(e.thumbnailUrl), authorIconUrl: image(e.authorIconUrl), footerIconUrl: image(e.footerIconUrl),
          }}
          target={target} roles={roles}
          extras={button ? { buttons: [{ label: kind === 'clip' && platform === 'youtube' ? 'Voir le Short' : WATCH[kind], url: 'https://twitch.tv', emoji: { live: '🔴', video: '▶️', clip: '🎬' }[kind] }] } : {}}
        />
      </div>
      {dialog}
    </div>
  )
}

// Channels of videos or clips: the lives' ones until the kind gets its own
function RouteEditor({ own, lives, onChange, guilds }: { own: AnnouncementTarget[] | null; lives: AnnouncementTarget[]; onChange: (targets: AnnouncementTarget[] | null) => void; guilds: AnnouncementTargetsPayload }) {
  return (
    <div className='grid gap-3'>
      <label className='flex items-center gap-2 text-sm'>
        <Switch checked={own === null} onCheckedChange={(same) => onChange(same ? null : lives)} /> Mêmes salons et mentions que les lives
      </label>
      {own !== null && <TargetsEditor guilds={guilds} targets={own} onChange={onChange} disabled={false} />}
    </div>
  )
}

function SubscriptionDialog({ initial, guilds, defaults, onClose }: { initial: Partial<Subscription>; guilds: AnnouncementTargetsPayload; defaults: Record<Platform, Payloads>; onClose: () => void }) {
  const isNew = !initial.id
  const [platform, setPlatform] = useState<Platform>(initial.platform ?? 'twitch')
  const [channel, setChannel] = useState(initial.channel ?? '')
  const [displayName, setDisplayName] = useState(initial.displayName ?? '')
  const [targets, setTargets] = useState<AnnouncementTarget[]>(initial.targets ?? [])
  const [payloads, setPayloads] = useState<Payloads>(() => initial.payloads
    ? { live: withEmbed(initial.payloads.live), video: withEmbed(initial.payloads.video), clip: withEmbed(initial.payloads.clip) }
    : defaults.twitch)
  const [config, setConfig] = useState<Config>(initial.config ?? EMPTY_CONFIG)
  const [require, setRequire] = useState((initial.config?.requireWords ?? []).join(', '))
  const [exclude, setExclude] = useState((initial.config?.excludeWords ?? []).join(', '))
  const set = (patch: Partial<Config>) => setConfig({ ...config, ...patch })
  const split = (t: string) => t.split(',').map((w) => w.trim()).filter(Boolean)
  const save = useMutation({
    mutationFn: () => {
      const body = {
        platform, channel, displayName, targets,
        payloads: { live: { ...payloads.live, embed: cleanEmbed(payloads.live.embed) }, video: { ...payloads.video, embed: cleanEmbed(payloads.video.embed) }, clip: { ...payloads.clip, embed: cleanEmbed(payloads.clip.embed) } },
        config: { ...config, requireWords: split(require), excludeWords: split(exclude) },
      }
      return isNew ? api('/streams', { method: 'POST', body }) : api(`/streams/${initial.id}`, { method: 'PUT', body })
    },
    onSuccess: () => { toast.success(isNew ? 'Chaîne ajoutée' : 'Chaîne modifiée'); onClose() },
  })
  const youtube = platform === 'youtube'
  const clips = KINDS[platform].includes('clip')
  const draft = { platform, targets, config }
  const routes = announced(draft).map((k) => targetsOf(draft, k))
  const noChannel = (!routes.length && !targets.length) || routes.some((r) => !r.length)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className='max-h-[92svh] overflow-y-auto sm:max-w-5xl'>
        <DialogHeader><DialogTitle>{isNew ? 'Suivre une chaîne' : `Modifier ${initial.displayName}`}</DialogTitle></DialogHeader>
        <Tabs defaultValue='general'>
          <TabsList className='h-auto flex-wrap [&>button]:h-8 [&>button]:flex-none'>
            <TabsTrigger value='general'>Chaîne</TabsTrigger>
            <TabsTrigger value='live'>Lives ({targets.length})</TabsTrigger>
            {youtube && <TabsTrigger value='video'>Vidéos ({targetsOf(draft, 'video').length})</TabsTrigger>}
            {clips && <TabsTrigger value='clip'>{clipLabel(platform)} ({targetsOf(draft, 'clip').length})</TabsTrigger>}
            <TabsTrigger value='role'>Rôle en live</TabsTrigger>
          </TabsList>
          <TabsContent value='general' className='mt-4 grid gap-4'>
            <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-3'>
              <div className='grid gap-1.5'>
                <Label>Plateforme</Label>
                <Select value={platform} disabled={!isNew} onValueChange={(v) => { setPlatform(v as Platform); if (isNew) setPayloads(defaults[v as Platform]) }}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{(Object.keys(PLATFORM) as Platform[]).map((p) => <SelectItem key={p} value={p}>{PLATFORM[p].label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-channel'>Chaîne</Label>
                <Input id='st-channel' value={channel} maxLength={200} onChange={(e) => setChannel(e.target.value)} placeholder={PLATFORM[platform].hint} />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-name'>Nom affiché</Label>
                <Input id='st-name' value={displayName} maxLength={100} onChange={(e) => setDisplayName(e.target.value)} placeholder='Nom de la chaîne par défaut' />
              </div>
            </div>
            {platform === 'tiktok' && (
              <div className='grid gap-1.5'>
                <Label>Membre Discord du streamer</Label>
                <UserPicker value={config.liveRole.userId ?? ''} onChange={(id) => set({ liveRole: { ...config.liveRole, userId: id || null } })} />
                <p className='text-xs text-muted-foreground'>Si le titre du live est inconnu alors qu’un filtre de mots est actif, le bot annonce le live dès que ce membre est connecté au serveur FiveM.</p>
              </div>
            )}
            {platform === 'tiktok' && (
              <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-3'>
                <div className='grid content-start gap-1.5 sm:col-span-2'>
                  <Label htmlFor='st-signal'>Nom dans la notification TikTok</Label>
                  <Input id='st-signal' value={config.signalName} maxLength={100} onChange={(e) => set({ signalName: e.target.value })} placeholder='Seulement si ce n’est ni le @compte ni le nom affiché' />
                </div>
                <div className='grid content-start gap-1.5'>
                  <Label htmlFor='st-hours'>Fermer l’annonce après (heures)</Label>
                  <Input id='st-hours' type='number' min={1} max={12} value={config.manualHours} onChange={(e) => set({ manualHours: Number(e.target.value) })} />
                </div>
              </div>
            )}
            <div className='flex flex-wrap gap-6'>
              {platform === 'tiktok' && <label className='flex items-center gap-2 text-sm'><Switch checked={config.untitled} onCheckedChange={(v) => set({ untitled: v })} /> Annoncer tous ses lives si le titre est inconnu, même hors du serveur</label>}
              <label className='flex items-center gap-2 text-sm'><Switch checked={config.lives} onCheckedChange={(v) => set({ lives: v })} /> Annoncer les lives</label>
              {youtube && <label className='flex items-center gap-2 text-sm'><Switch checked={config.videos} onCheckedChange={(v) => set({ videos: v })} /> Nouvelles vidéos</label>}
              {clips && <label className='flex items-center gap-2 text-sm'><Switch checked={config.shorts} onCheckedChange={(v) => set({ shorts: v })} /> {youtube ? 'Shorts' : 'Clips'}</label>}
              <label className='flex items-center gap-2 text-sm'><Switch checked={config.watchButton} onCheckedChange={(v) => set({ watchButton: v })} /> Bouton de lien sous le message</label>
              <label className='flex items-center gap-2 text-sm'><Switch checked={config.refresh} onCheckedChange={(v) => set({ refresh: v })} /> Mettre le message à jour pendant le live (toutes les 5 min)</label>
            </div>
            <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-3'>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-require'>Doit contenir un de ces mots ou #hashtags</Label>
                <Input id='st-require' value={require} onChange={(e) => setRequire(e.target.value)} placeholder='#BrothersLife, RP (vide = tout)' />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='st-exclude'>Ignorer si contient</Label>
                <Input id='st-exclude' value={exclude} onChange={(e) => setExclude(e.target.value)} placeholder='rediffusion, #test' />
              </div>
              <div className='grid gap-1.5'>
                <Label>À la fin du live</Label>
                <Select value={config.endAction} onValueChange={(v) => set({ endAction: v as Config['endAction'] })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value='edit'>Modifier le message (durée, pic, replay)</SelectItem>
                    <SelectItem value='delete'>Supprimer le message</SelectItem>
                    <SelectItem value='none'>Ne rien faire</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </TabsContent>
          <TabsContent value='live' className='mt-4 grid gap-6'>
            <TargetsEditor guilds={guilds} targets={targets} onChange={setTargets} disabled={false} />
            <PayloadEditor platform={platform} kind='live' standard={defaults[platform].live} button={config.watchButton} idPrefix='live' value={payloads.live} onChange={(live) => setPayloads({ ...payloads, live })} guilds={guilds} target={targets[0]} />
          </TabsContent>
          {youtube && (
            <TabsContent value='video' className='mt-4 grid gap-6'>
              <RouteEditor own={config.videoTargets} lives={targets} onChange={(videoTargets) => set({ videoTargets })} guilds={guilds} />
              <PayloadEditor platform={platform} kind='video' standard={defaults[platform].video} button={config.watchButton} idPrefix='video' value={payloads.video} onChange={(video) => setPayloads({ ...payloads, video })} guilds={guilds} target={targetsOf(draft, 'video')[0]} />
            </TabsContent>
          )}
          {clips && (
            <TabsContent value='clip' className='mt-4 grid gap-6'>
              {!youtube && <p className='text-sm text-muted-foreground'>Le bot regarde les nouveaux clips de la chaîne toutes les 5 min et en annonce 3 au plus à chaque fois. Le filtre de mots s’applique au titre du clip. {'{clip.auteur}'} donne le nom de la personne qui l’a créé.</p>}
              <RouteEditor own={config.clipTargets} lives={targets} onChange={(clipTargets) => set({ clipTargets })} guilds={guilds} />
              <PayloadEditor platform={platform} kind='clip' standard={defaults[platform].clip} button={config.watchButton} idPrefix='clip' value={payloads.clip} onChange={(clip) => setPayloads({ ...payloads, clip })} guilds={guilds} target={targetsOf(draft, 'clip')[0]} />
            </TabsContent>
          )}
          <TabsContent value='role' className='mt-4 grid gap-4'>
            <p className='text-sm text-muted-foreground'>Pendant ses lives, le membre Discord qui possède la chaîne reçoit un rôle, retiré à la fin.{platform === 'tiktok' ? ' Ce membre se choisit dans l’onglet Chaîne ; il peut aussi annoncer ses lives avec /live.' : ''}</p>
            {platform !== 'tiktok' && (
              <div className='grid gap-1.5 sm:max-w-sm'>
                <Label>Membre Discord du streamer</Label>
                <UserPicker value={config.liveRole.userId ?? ''} onChange={(id) => set({ liveRole: { ...config.liveRole, userId: id || null } })} />
              </div>
            )}
            <div className='grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2'>
              {guilds.map((g) => (
                <div key={g.id} className='grid min-w-0 gap-1'>
                  <span className='truncate text-xs text-muted-foreground'>{g.name}</span>
                  <Select value={config.liveRole.roleByGuild[g.id] ?? 'none'} onValueChange={(v) => { const roleByGuild = { ...config.liveRole.roleByGuild }; if (v === 'none') delete roleByGuild[g.id]; else roleByGuild[g.id] = v; set({ liveRole: { ...config.liveRole, roleByGuild } }) }}>
                    <SelectTrigger aria-label={`Rôle en live sur ${g.name}`}><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value='none'>Aucun</SelectItem>{g.roles.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              ))}
            </div>
          </TabsContent>
        </Tabs>
        <DialogFooter>
          <Button variant='outline' onClick={onClose}>Annuler</Button>
          <Button onClick={() => save.mutate()} disabled={!channel.trim() || noChannel || save.isPending}><Save /> Enregistrer</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
