import { createFileRoute, Link } from '@tanstack/react-router'
import { Compass } from 'lucide-react'
import { useMe } from '@/hooks/use-me'
import { Page, EmptyState } from '@/components/app/ui'
import { visibleSpaces } from '@/components/layout/nav'

export const Route = createFileRoute('/_authenticated/space/$id')({
  component: SpacePage,
})

// Front page of a space: every tool with what it is for
function SpacePage() {
  const { id } = Route.useParams()
  const { can } = useMe()
  const space = visibleSpaces(can).find((s) => s.id === id)
  if (!space) return <Page title='Espace'><EmptyState title='Rien à ouvrir ici' icon={Compass}>Cet espace n’existe pas, ou ton rang n’y donne pas accès.</EmptyState></Page>
  return (
    <Page title={space.title} description={space.tagline}>
      {space.groups.map((group) => (
        <section key={group.title} aria-labelledby={`g-${group.title}`} className='grid gap-3'>
          <h2 id={`g-${group.title}`} className='flex items-center gap-2.5 text-base font-semibold'><span aria-hidden className='slash' />{group.title}</h2>
          <ul className='stagger grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 xl:grid-cols-3'>
            {group.items.map((item) => (
              <li key={item.url}>
                <Link to={item.url} className='lift flex h-full items-start gap-3 rounded-lg border bg-card p-4 transition-colors hover:border-primary/60 focus-visible:border-primary focus-visible:outline-none'>
                  <span className='grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary dark:text-brand' aria-hidden><item.icon className='size-5' /></span>
                  <span className='grid min-w-0 gap-1'>
                    <span className='font-medium'>{item.short ?? item.title}</span>
                    <span className='text-sm text-muted-foreground'>{item.about}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Page>
  )
}
