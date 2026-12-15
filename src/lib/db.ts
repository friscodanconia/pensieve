import { supabase, isSupabaseConfigured } from './supabase'
import type { Project, TabColor, TabData } from '../types'
import { TAB_COLORS, TAB_THINK } from '../types'
import { migrateProject } from '../store'

interface DbProject {
  id: string
  user_id: string
  title: string
  active_tab: number
  created_at: string
  updated_at: string
}

interface DbTab {
  id: string
  project_id: string
  tab_index: number
  color: string
  content: string
  has_content: boolean
}

function toProject(dbProject: DbProject, dbTabs: DbTab[]): Project {
  const maxIndex = dbTabs.reduce((max, t) => Math.max(max, t.tab_index), 2)
  const tabCount = Math.max(3, maxIndex + 1)

  const tabs: TabData[] = Array.from({ length: tabCount }, (_, i) => {
    const tab = dbTabs.find(t => t.tab_index === i)
    const fallbackColor: TabColor = TAB_COLORS[i] || 'amber'
    const color = (tab?.color === 'coral' || tab?.color === 'amber' || tab?.color === 'sage')
      ? tab.color
      : fallbackColor

    return {
      color,
      content: tab?.content || '',
      hasContent: Boolean(tab?.has_content),
    }
  })

  const rawProject: Project = {
    id: dbProject.id,
    title: dbProject.title,
    tabs,
    activeTab: dbProject.active_tab ?? 0,
    createdAt: new Date(dbProject.created_at).getTime(),
    updatedAt: new Date(dbProject.updated_at).getTime(),
  }

  return migrateProject(rawProject)
}

export async function fetchProjects(userId: string): Promise<Project[]> {
  if (!isSupabaseConfigured()) return []

  const { data: projects, error: projErr } = await supabase
    .from('projects')
    .select('*')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })

  if (projErr || !projects?.length) return []

  const projectIds = projects.map(p => p.id)
  const { data: tabs } = await supabase
    .from('tabs')
    .select('*')
    .in('project_id', projectIds)

  const allTabs = tabs || []

  return projects.map(p => {
    const projectTabs = allTabs.filter(t => t.project_id === p.id)
    const needsMigration =
      projectTabs.length > 3 ||
      projectTabs.some(t => t.tab_index > 2) ||
      projectTabs.find(t => t.tab_index === 0)?.color === 'coral'

    const migrated = toProject(p, projectTabs)
    if (needsMigration) {
      upsertProject(userId, migrated).catch(() => {})
    }
    return migrated
  })
}

export async function upsertProject(userId: string, project: Project): Promise<void> {
  if (!isSupabaseConfigured()) return

  await supabase.from('projects').upsert({
    id: project.id,
    user_id: userId,
    title: project.title,
    active_tab: project.activeTab,
    created_at: new Date(project.createdAt).toISOString(),
    updated_at: new Date(project.updatedAt).toISOString(),
  })

  const tabRows = TAB_COLORS.map((color, i) => {
    const tab = project.tabs[i]
    const content = i === TAB_THINK
      ? (project.thinkContent ?? tab?.content ?? '')
      : (tab?.content ?? '')
    const hasContent = i === TAB_THINK
      ? Boolean(content.trim())
      : Boolean(tab?.hasContent)

    return {
      project_id: project.id,
      tab_index: i,
      color: tab?.color || color,
      content,
      has_content: hasContent,
    }
  })

  await supabase.from('tabs').upsert(tabRows, {
    onConflict: 'project_id,tab_index',
  })

  // Clean up any leftover 5-tab rows beyond index 2
  await supabase
    .from('tabs')
    .delete()
    .eq('project_id', project.id)
    .gt('tab_index', 2)
}

export async function deleteProjectFromDb(projectId: string): Promise<void> {
  if (!isSupabaseConfigured()) return
  // Tabs cascade-delete via FK
  await supabase.from('projects').delete().eq('id', projectId)
}

export async function migrateLocalProjects(userId: string, localProjects: Project[]): Promise<void> {
  if (!isSupabaseConfigured()) return

  // Check if user already has projects in the DB
  const { count } = await supabase
    .from('projects')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)

  // Only migrate if user has no existing projects
  if (count && count > 0) return

  // Filter out empty untouched default notes
  const realProjects = localProjects.filter(p => {
    if (p.title === 'Welcome to Pensieve' && p.tabs.filter(t => t.hasContent).length <= 1) {
      return false
    }
    if (p.title === 'Untitled' && p.tabs.every(t => !t.hasContent) && !p.thinkContent?.trim()) {
      return false
    }
    return true
  })

  for (const project of realProjects) {
    await upsertProject(userId, project)
  }
}
