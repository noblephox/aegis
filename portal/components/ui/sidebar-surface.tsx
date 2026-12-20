"use client"

import * as React from "react"

const SidebarSurfaceContext = React.createContext(false)

function SidebarSurfaceProvider({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <SidebarSurfaceContext.Provider value={true}>
      {children}
    </SidebarSurfaceContext.Provider>
  )
}

function useInSidebarSurface() {
  return React.useContext(SidebarSurfaceContext)
}

export { SidebarSurfaceProvider, useInSidebarSurface }
