'use client'
export default function Error({error,reset}:{error:Error;reset:()=>void}){return <div role="alert" className="card p-8"><h1 className="page-title">Something went wrong</h1><p className="muted my-3">{error.message}</p><button className="btn btn-primary" onClick={reset}>Try again</button></div>}
