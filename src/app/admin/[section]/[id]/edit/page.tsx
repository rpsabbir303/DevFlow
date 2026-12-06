import { notFound } from 'next/navigation'
import { z } from 'zod'
import { isDemoMode } from '@/lib/config'
import { loadFormChoices } from '@/lib/form-choices-server'
import { findResult } from '@/lib/repository'
import { PageHeading } from '@/components/page-heading'
import { LazyRecordForm } from '@/components/dynamic-modules'

export default async function EditRecord({ params }: { params: Promise<{ section: string; id: string }> }) {
  const { section, id } = await params
  if (!['clients', 'projects', 'tasks'].includes(section)) notFound()
  if (!isDemoMode() && !z.uuid().safeParse(id).success) notFound()
  const kind = section as 'clients' | 'projects' | 'tasks'
  const [{ record, error }, choices] = await Promise.all([
    findResult(kind, id),
    loadFormChoices(kind, 'ADMIN'),
  ])
  if (error) {
    return (
      <>
        <PageHeading title={`Edit ${section.slice(0, -1)}`} description={`Unable to load record ${id}.`} />
        <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
          {error}
        </p>
      </>
    )
  }
  if (!record) notFound()
  return (
    <>
      <PageHeading title={`Edit ${section.slice(0, -1)}`} description={`Update ${String(record.name || record.title || id)}.`} />
      <LazyRecordForm kind={kind} id={id} initial={record} choices={choices} />
    </>
  )
}
