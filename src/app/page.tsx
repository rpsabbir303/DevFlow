import { redirect } from 'next/navigation'
import { currentUser } from '@/lib/auth'

export const dynamic = 'force-dynamic'

type SearchParams = Record<string, string | string[] | undefined>

function first(value: string | string[] | undefined): string | null {
  return (Array.isArray(value) ? value[0] : value) ?? null
}

export default async function Home({ searchParams }: { searchParams?: Promise<SearchParams> }) {
  const user = await currentUser()
  if (user?.role === 'ADMIN') redirect('/admin/dashboard')
  if (user?.role === 'DEVELOPER') redirect('/developer/dashboard')

  const params = searchParams ? await searchParams : {}
  const forwarded = new URLSearchParams()
  for (const key of ['error', 'error_code', 'error_description'] as const) {
    const val = first(params[key])
    if (val) forwarded.set(key, val)
  }
  const qs = forwarded.toString()
  redirect(qs ? `/login?${qs}` : '/login')
}
