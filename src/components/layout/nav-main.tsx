"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"

export function NavMain({
  items,
}: {
  items: {
    title: string
    url: string
    icon?: React.ReactNode
    isActive?: boolean
  }[]
}) {
  const pathname = usePathname()

  // Determine whether the current browser path hits the menu URL.
  function isUrlMatched(url: string) {
    return pathname === url || pathname.startsWith(`${url}/`)
  }

  return (
    <SidebarGroup>
      <SidebarMenu>
        {items.map((item) => {
          const active = isUrlMatched(item.url)
          return (
            <SidebarMenuItem key={item.url} className="mb-1 magnetic-nav-item">
              <SidebarMenuButton
                asChild
                isActive={active}
                tooltip={item.title}
              >
                <Link
                  href={item.url}
                  prefetch={true}
                  aria-current={active ? "page" : undefined}
                >
                  {item.icon}
                  <span>{item.title}</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )
        })}
      </SidebarMenu>
    </SidebarGroup>
  )
}
