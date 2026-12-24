import { createFileRoute, redirect } from '@tanstack/react-router'
import { FIRST_DOC_SLUG } from '../../lib/site'

export const Route = createFileRoute('/docs/')({
  beforeLoad: () => {
    throw redirect({ to: '/docs/$', params: { _splat: FIRST_DOC_SLUG } })
  },
})