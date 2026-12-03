import { notFound } from 'next/navigation'
import { z } from 'zod'
import { isDemoMode } from '@/lib/config'
import { findResult } from '@/lib/repository'
import { PageHeading } from '@/components/page-heading'
import { RecordForm } from '@/components/record-form'

export default async function EditRecord({ params }: { params: Promise<{ section: string; id: string }> }) {
  const { section, id } = await params
  if (!['clients', 'projects', 'tasks'].includes(section)) notFound()
  if (!isDemoMode() && !z.uuid().safeParse(id).success) notFound()
  const { record, error } = await findResult(section as 'clients' | 'projects' | 'tasks', id)
  if (error) {
    return (
      <>
        <PageHeading title={`Edit ${section.slice(0, -1)}`} description={`Unable to load record ${id}.`} />
        <p role="alert" className="mb-5 rounded-lg bg-rose-50 p-4 text-sm text-rose-700">
          {error}
        </p>
      </>
    )
  }
  if (!record) notFound()
  return (
    <>
      <PageHeading title={`Edit ${section.slice(0, -1)}`} description={`Update ${String(record.name || record.title || id)}.`} />
      <RecordForm kind={section as 'clients' | 'projects' | 'tasks'} id={id} initial={record} />
    </>
  )
}
