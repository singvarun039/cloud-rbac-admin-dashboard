import { Button } from '../../components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import { Skeleton } from '../../components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { Archive, ChevronDown, Pencil } from 'lucide-react';
import { formatDate } from '../../utils/format';
import type { Project } from '../../api/projects';

interface ProjectsTableProps {
  projects: Project[];
  loading: boolean;
  canEditProjects: boolean;
  canWriteProjects: boolean;
  ownerLabel: (ownerId: string | null) => string;
  onOpenEdit: (p: Project) => void;
  onRequestArchive: (p: Project) => void;
}

export function ProjectsTable({
  projects,
  loading,
  canEditProjects,
  canWriteProjects,
  ownerLabel,
  onOpenEdit,
  onRequestArchive,
}: ProjectsTableProps) {
  const tableHead = (
    <TableHeader>
      <TableRow>
        <TableHead>Name</TableHead>
        <TableHead>Owner</TableHead>
        <TableHead>Archived</TableHead>
        <TableHead>Created</TableHead>
        <TableHead>Updated</TableHead>
        <TableHead className="w-[120px] text-right">Actions</TableHead>
      </TableRow>
    </TableHeader>
  );

  if (loading) {
    return (
      <Table>
        {tableHead}
        <TableBody>
          {Array.from({ length: 6 }).map((_, idx) => (
            <TableRow key={idx}>
              <TableCell>
                <Skeleton className="h-4 w-40" />
              </TableCell>
              <TableCell>
                <Skeleton className="h-4 w-32" />
              </TableCell>
              <TableCell>
                <Skeleton className="h-4 w-16" />
              </TableCell>
              <TableCell>
                <Skeleton className="h-4 w-32" />
              </TableCell>
              <TableCell>
                <Skeleton className="h-4 w-32" />
              </TableCell>
              <TableCell className="text-right">
                <Skeleton className="ml-auto h-8 w-10" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  }

  if (projects.length === 0) {
    return <div className="py-10 text-center text-sm text-slate-500">No projects found.</div>;
  }

  return (
    <div className="table-wrap">
      <Table>
        {tableHead}
        <TableBody>
          {projects.map((p) => (
            <TableRow key={p.id}>
              <TableCell className="font-medium">{p.name}</TableCell>
              <TableCell className="text-slate-500">{ownerLabel(p.ownerId)}</TableCell>
              <TableCell>{p.isArchived ? 'Yes' : 'No'}</TableCell>
              <TableCell className="text-slate-500">{formatDate(p.createdAt)}</TableCell>
              <TableCell className="text-slate-500">{formatDate(p.updatedAt)}</TableCell>
              <TableCell className="text-right">
                {/* Archived projects are read-only: the API refuses edits and re-archiving. */}
                {!p.isArchived && (canEditProjects || canWriteProjects) ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="sm" type="button" className="h-8 px-2">
                        Action <ChevronDown className="ml-1 h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {canEditProjects ? (
                        <DropdownMenuItem onSelect={() => onOpenEdit(p)}>
                          <Pencil className="mr-2 h-4 w-4" /> Edit
                        </DropdownMenuItem>
                      ) : null}
                      {canEditProjects && canWriteProjects ? <DropdownMenuSeparator /> : null}
                      {canWriteProjects ? (
                        <DropdownMenuItem
                          onSelect={() => onRequestArchive(p)}
                          className="text-red-700 focus:bg-red-50 focus:text-red-700"
                        >
                          <Archive className="mr-2 h-4 w-4" /> Archive
                        </DropdownMenuItem>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : (
                  <span className="text-sm text-slate-500">-</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
