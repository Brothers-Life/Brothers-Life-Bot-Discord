import { useEffect, useRef } from 'react'
import { Outlet } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { getCookie } from '@/lib/cookies'
import { cn } from '@/lib/utils'
import { LayoutProvider } from '@/context/layout-provider'
import { useMe } from '@/hooks/use-me'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { AppSidebar } from '@/components/layout/app-sidebar'
import { SkipToMain } from '@/components/skip-to-main'
import { useTelemetryStream } from '@/features/telemetry/use-stream'

type AuthenticatedLayoutProps = {
  children?: React.ReactNode
}

// The game sends something every few seconds: pages are refreshed together at most this often, and a search is never
// run again by itself (it reads millions of rows)
const REFRESH_MS = 15_000

function TelemetryUpdateListener() {
  const { can } = useMe()
  const queryClient = useQueryClient()
  const waiting = useRef(new Set<string>())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }, [])
  useTelemetryStream((tick) => {
    for (const family of tick.updates ?? []) if (family !== 'search') waiting.current.add(family)
    if (!waiting.current.size || timer.current) return
    timer.current = setTimeout(() => {
      timer.current = null
      const families = new Set(waiting.current)
      waiting.current.clear()
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] === 'telemetry'
          && typeof query.queryKey[1] === 'string'
          && families.has(query.queryKey[1]),
      })
    }, REFRESH_MS)
  }, can('telemetry.view'))
  return null
}

export function AuthenticatedLayout({ children }: AuthenticatedLayoutProps) {
  const defaultOpen = getCookie('sidebar_state') !== 'false'
  return (
      <LayoutProvider>
        <SidebarProvider defaultOpen={defaultOpen}>
          <SkipToMain />
          <AppSidebar />
          <SidebarInset
            className={cn(
              // Set content container, so we can use container queries
              '@container/content',

              // If layout is fixed, set the height
              // to 100svh to prevent overflow
              'has-data-[layout=fixed]:h-svh',

              // If layout is fixed and sidebar is inset,
              // set the height to 100svh - spacing (total margins) to prevent overflow
              'peer-data-[variant=inset]:has-data-[layout=fixed]:h-[calc(100svh-(var(--spacing)*4))]'
            )}
          >
            <TelemetryUpdateListener />
            {children ?? <Outlet />}
          </SidebarInset>
        </SidebarProvider>
      </LayoutProvider>
  )
}
