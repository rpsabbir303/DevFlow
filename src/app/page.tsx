import { redirect } from 'next/navigation'
import { currentUser } from '@/lib/auth'

export const dynamic = 'force-dynamic'

export default async function Home() {
  const user = await currentUser()
  redirect(user?.role === 'ADMIN' ? '/admin/dashboard' : user?.role === 'DEVELOPER' ? '/developer/dashboard' : '/login')
}
