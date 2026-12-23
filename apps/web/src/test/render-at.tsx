import { act, render } from '@testing-library/react'
import { RouterProvider } from '@tanstack/react-router'
import { getRouter } from '../router'

/** Renders the page at a path, with the header and footer around it. */
export async function renderAt(path: string) {
  const router = getRouter()
  await act(async () => {
    await router.navigate({ to: path as '/' })
  })
  return { ...render(<RouterProvider router={router} />), router }
}
