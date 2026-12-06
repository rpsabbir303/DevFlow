import { notFound } from 'next/navigation'
import { z } from 'zod'
import { isDemoMode } from '@/lib/config'
import { requireRole } from '@/lib/auth'
import { loadFormChoices } from '@/lib/form-choices-server'
import { findResult } from '@/lib/repository'
import { PageHeading } from '@/components/page-heading'
import { LazyRecordForm } from '@/components/dynamic-modules'

export default async function DeveloperEditRecord({
  params,
}: {
  params: Promise<{ section: string; id: string }>
}) {
  await requireRole('DEVELOPER')
  const { section, id } = await params
  if (!['projects', 'my-tasks'].includes(section)) notFound()
  if (!isDemoMode() && !z.uuid().safeParse(id).success) notFound()

  const kind = section === 'projects' ? 'projects' : 'tasks'
  const [{ record, error }, choices] = await Promise.all([
    findResult(kind, id),
    loadFormChoices(kind, 'DEVELOPER'),
  ])
  if (error) {
    return (
      <>
        <PageHeading
          title={kind === 'projects' ? 'Edit project details' : 'Edit task'}
          description={`Unable to load record ${id}.`}
        />
        <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
          {error}
        </p>
      </>
    )
  }
  if (!record) notFound()

  return (
    <>
      <PageHeading
        title={kind === 'projects' ? 'Edit project details' : 'Edit task'}
        description={`Update ${String(record.name || record.title || id)}.`}
      />
      <LazyRecordForm
        kind={kind}
        id={id}
        initial={record}
        choices={choices}
        role="DEVELOPER"
        redirectTo={kind === 'projects' ? `/developer/projects/${id}` : `/developer/my-tasks/${id}`}
      />
    </>
  )
}
