import { redirect } from 'next/navigation'
import { currentUser } from '@/lib/auth'
import { AuthForm } from '@/components/auth-form'

export const dynamic = 'force-dynamic'

export default async function Forgot() {
  const user = await currentUser()
  if (user) redirect('/')
  return <AuthForm mode="forgot" />
}
