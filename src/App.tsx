// 画面の切り替え。URL の # 以降で「ライブラリ(フォルダ)」と「ノート」を表す。
import { useEffect, useState } from 'react'
import { EditorView } from './EditorView'
import { Library } from './Library'
import { Host } from './ui'

type Route = { view: 'lib'; folder: string | null } | { view: 'doc'; id: string; page?: number }

function parse(): Route {
  const h = location.hash.replace(/^#\/?/, '')
  const [kind, id, page] = h.split('/')
  if (kind === 'doc' && id) return { view: 'doc', id, page: page ? Number(page) : undefined }
  if (kind === 'f' && id) return { view: 'lib', folder: id }
  return { view: 'lib', folder: null }
}

export function App() {
  const [route, setRoute] = useState<Route>(parse)
  useEffect(() => {
    const on = () => setRoute(parse())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const [lastFolder, setLastFolder] = useState<string | null>(null)
  useEffect(() => {
    if (route.view === 'lib') setLastFolder(route.folder)
  }, [route])
  return (
    <>
      {route.view === 'doc' ? (
        <EditorView key={route.id + ':' + (route.page ?? '')} id={route.id} page={route.page} onBack={() => (location.hash = lastFolder ? `#/f/${lastFolder}` : '#/')} />
      ) : (
        <Library
          folder={route.folder}
          onFolder={(id) => (location.hash = id ? `#/f/${id}` : '#/')}
          onOpen={(id, page) => (location.hash = page !== undefined ? `#/doc/${id}/${page}` : `#/doc/${id}`)}
        />
      )}
      <Host />
    </>
  )
}
