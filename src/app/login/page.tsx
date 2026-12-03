import { redirect } from 'next/navigation'
import { currentAuthState } from '@/lib/auth'
import { AuthForm } from '@/components/auth-form'

export const dynamic = 'force-dynamic'

function loginNotice(state: Awaited<ReturnType<typeof currentAuthState>>): string | undefined {
  if (state.status === 'profile_error') {
    const detail = state.code ? `${state.code}: ${state.message}` : state.message
    return `Signed in, but your profile could not be loaded (${detail}). Ensure the PostgreSQL authenticated role has SELECT access on public.profiles.`
  }
  if (state.status === 'profile_missing') {
    return 'Signed in, but no DevFlow profile exists for this account. Contact an administrator.'
  }
  if (state.status === 'inactive') {
    return 'Your DevFlow account is inactive or has no assigned workspace role. Contact an administrator.'
  }
  return undefined
}

export default async function Login() {
  const state = await currentAuthState()
  if (state.status === 'authenticated') redirect('/')
  return <AuthForm mode="login" initialError={loginNotice(state)} />
}
