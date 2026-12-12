import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { buttonVariants } from '../../components/ui/button-variants';
import { Card, CardContent } from '../../components/ui/card';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../components/ui/alert-dialog';
import { Input } from '../../components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { Separator } from '../../components/ui/separator';
import { toast } from '../../components/ui/use-toast';
import { PageStatsGrid } from '../../components/common/PageStatsGrid';
import { TablePagination } from '../../components/common/TablePagination';
import { ProjectModal } from './ProjectModal';
import { ProjectsTable } from './ProjectsTable';
import { ALL_OWNERS, useProjectsPage } from './useProjectsPage';

export default function ProjectsPage() {
  const p = useProjectsPage();

  const stats = [
    { title: 'Total Projects', value: p.total, loading: p.loading },
    { title: 'Showing', value: p.projects.length, loading: p.loading },
    { title: 'Page', value: `${p.page} / ${p.totalPages}`, loading: p.loading },
    { title: 'Page Size', value: p.limit, loading: p.loading },
  ];

  return (
    <div className="w-full space-y-4">
      {p.success ? (
        <Alert variant="success">
          <AlertDescription>{p.success}</AlertDescription>
        </Alert>
      ) : null}
      {p.error ? (
        <Alert variant="destructive">
          <AlertTitle>Error</AlertTitle>
          <AlertDescription>{p.error}</AlertDescription>
        </Alert>
      ) : null}

      <PageStatsGrid stats={stats} />

      <Card>
        <CardContent className="pt-6">
          <div className="filters-row">
            <div className="filters-inputs-grid">
              <Input
                value={p.searchInput}
                onChange={(e) => p.setSearchInput(e.target.value)}
                type="text"
                placeholder="Search by name"
                aria-label="Search"
                className="h-10 w-full placeholder:text-slate-400"
              />
              {p.users.length > 0 ? (
                <Select value={p.ownerInput} onValueChange={p.setOwnerInput}>
                  <SelectTrigger className="h-10 w-full" aria-label="Owner">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_OWNERS}>All owners</SelectItem>
                    {p.users.map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {u.email}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}
              <Select
                value={p.includeArchivedInput ? 'true' : 'false'}
                onValueChange={(v) => p.setIncludeArchivedInput(v === 'true')}
              >
                <SelectTrigger className="h-10 w-full" aria-label="Archived projects">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="false">Active only</SelectItem>
                  <SelectItem value="true">Include archived</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="filters-actions">
              <Button
                type="button"
                onClick={p.onApplyFilters}
                disabled={p.loading}
                className="filter-btn"
              >
                Apply Filters
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={p.onResetFilters}
                disabled={p.loading}
                className="filter-btn"
              >
                Reset Filters
              </Button>
              <Separator orientation="horizontal" className="sm:hidden" />
              <Separator orientation="vertical" className="hidden h-6 sm:block" />
              <Button
                type="button"
                className="filter-btn"
                onClick={p.openCreate}
                disabled={!p.canWriteProjects}
              >
                Create Project
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="w-full">
        <CardContent className="pt-6">
          <ProjectsTable
            projects={p.projects}
            loading={p.loading}
            canEditProjects={p.canEditProjects}
            canWriteProjects={p.canWriteProjects}
            ownerLabel={p.ownerLabel}
            onOpenEdit={p.openEdit}
            onRequestArchive={p.requestArchive}
          />
          <TablePagination
            page={p.page}
            totalPages={p.totalPages}
            hasNext={p.hasNext}
            limit={p.limit}
            showingFrom={p.showingFrom}
            showingTo={p.showingTo}
            total={p.total}
            resourceLabel="projects"
            loading={p.loading}
            onPageChange={p.setPage}
            onLimitChange={(l) => {
              p.setLimit(l);
              p.setPage(1);
            }}
          />
        </CardContent>
      </Card>

      <ProjectModal
        open={p.formOpen}
        project={p.editingProject}
        users={p.users}
        canSubmit={p.editingProject ? p.canEditProjects : p.canWriteProjects}
        onClose={p.closeForm}
        onSaved={p.onSaved}
        onError={(msg) => toast.error('Action failed', { description: msg })}
      />

      <AlertDialog
        open={p.archiveOpen}
        onOpenChange={(open) => {
          p.setArchiveOpen(open);
          if (!open) p.setArchiveProject(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive project?</AlertDialogTitle>
            <AlertDialogDescription>
              {p.archiveProject
                ? `Archive project "${p.archiveProject.name}"? It will be hidden unless you include archived projects, and its name can be reused.`
                : 'Archive this project?'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
            <AlertDialogAction
              type="button"
              className={buttonVariants({ variant: 'destructive' })}
              onClick={(e) => {
                // Keep the dialog open until the request finishes.
                e.preventDefault();
                void p.onConfirmArchive();
              }}
              disabled={!p.archiveProject || p.archiving}
            >
              {p.archiving ? 'Archiving…' : 'Archive'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
