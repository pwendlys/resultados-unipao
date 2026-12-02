import { useState, useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { 
  FileCheck, 
  ArrowRight,
  Calendar,
  Building2,
  CheckCircle,
  AlertTriangle,
  Clock,
  PenTool,
  FileText,
  Filter,
  RefreshCw
} from 'lucide-react';
import { useFiscalReports } from '@/hooks/useFiscalReports';

import { cn } from '@/lib/utils';
import { accountFilterValues, bankAccountLabel } from '@/lib/bankAccounts';

interface FiscalReportsListProps {
  onNavigateToPage?: (page: string) => void;
}

const defaults = { account: 'all', month: 'all', stage: 'all', signature: 'all', order: 'newest' };
const filterKey = 'unipao-fiscal-report-filters-v1';
const readFilters = (): typeof defaults => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(filterKey) || '{}');
    return { ...defaults, ...Object.fromEntries(Object.keys(defaults).filter(key => typeof saved?.[key] === 'string').map(key => [key, saved[key]])) };
  } catch { return { ...defaults }; }
};

const monthKey = (value: string) => {
  const match = /^(\d{1,2})\/(\d{4})$/.exec(value.trim());
  return match && Number(match[1]) >= 1 && Number(match[1]) <= 12 ? match[2] + '-' + match[1].padStart(2, '0') : value;
};
const monthLabel = (key: string) => {
  if (!/^\d{4}-\d{2}$/.test(key)) return key;
  const [year, month] = key.split('-').map(Number);
  const label = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)));
  return label.charAt(0).toUpperCase() + label.slice(1);
};
const stageFor = (report: { pdf_url: string | null; status: string }, count: number, treasurer: boolean) =>
  report.pdf_url || report.status === 'finished' || treasurer ? 'finished' : count >= 3 ? 'treasury' : 'review';

interface ListStats {
  signatureCount: number;
  diligenceCount: number;
  hasTreasurerSigned: boolean;
  hasMySignature: boolean | null;
}
const readPages = async <T,>(load: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> => {
  const rows: T[] = [];
  for (let from = 0; ; from += 500) {
    const { data, error } = await load(from, from + 499);
    if (error) throw error;
    const page = data || [];
    rows.push(...page);
    if (page.length < 500) return rows;
  }
};
const useListStats = (ids: string[]) => {
  const [userId, setUserId] = useState<string | null | undefined>(undefined);
  const queryClient = useQueryClient();
  useEffect(() => {
    let active = true;
    let received = false;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      received = true;
      if (active) setUserId(session?.user.id ?? null);
    });
    supabase.auth.getSession().then(({ data }) => {
      if (active && !received) setUserId(data.session?.user.id ?? null);
    }).catch(() => { if (active && !received) setUserId(null); });
    return () => { active = false; subscription.unsubscribe(); };
  }, []);
  useEffect(() => {
    const invalidate = () => {
      void queryClient.invalidateQueries({ queryKey: ['fiscal-filter-stats'] });
      void queryClient.invalidateQueries({ queryKey: ['fiscal-reports'] });
    };
    const channel = supabase.channel('fiscal-filter-list-updates')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fiscal_report_signatures' }, invalidate)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'treasurer_signatures' }, invalidate)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fiscal_user_reviews' }, invalidate)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fiscal_reports' }, invalidate)
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [queryClient]);
  return useQuery({
    queryKey: ['fiscal-filter-stats', ids, userId],
    enabled: ids.length > 0 && userId !== undefined,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchInterval: 30000,
    queryFn: async (): Promise<Record<string, ListStats>> => {
      const result: Record<string, ListStats> = {};
      for (let i = 0; i < ids.length; i += 50) {
        const batch = ids.slice(i, i + 50);
        const [signatures, divergences, treasury] = await Promise.all([
          readPages<{ report_id: string; user_id: string }>((from, to) => supabase.from('fiscal_report_signatures').select('report_id, user_id').in('report_id', batch).order('id').range(from, to)),
          readPages<{ report_id: string; transaction_id: string }>((from, to) => supabase.from('fiscal_user_reviews').select('report_id, transaction_id').in('report_id', batch).eq('status', 'divergent').order('id').range(from, to)),
          readPages<{ report_id: string }>((from, to) => supabase.from('treasurer_signatures').select('report_id').in('report_id', batch).order('id').range(from, to)),
        ]);
        for (const id of batch) {
          const users = new Set(signatures.filter(s => s.report_id === id).map(s => s.user_id));
          result[id] = {
            signatureCount: users.size,
            diligenceCount: new Set(divergences.filter(r => r.report_id === id).map(r => r.transaction_id)).size,
            hasTreasurerSigned: treasury.some(t => t.report_id === id),
            hasMySignature: userId ? users.has(userId) : null,
          };
        }
      }
      return result;
    },
  });
};
const selectClass = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

interface ProgressResult {
  progress: number;
  label: string;
  statusLabel: string;
  statusVariant: 'default' | 'secondary' | 'outline';
  barColor: string;
}

const computeReportProgress = (
  report: { total_entries: number | null; pending_count: number | null; pdf_url: string | null; status: string },
  signatureCount: number,
  hasTreasurerSigned: boolean
): ProgressResult => {
  // A) Finalizado: treasurer generated final PDF OR treasurer already signed
  if (stageFor(report, signatureCount, hasTreasurerSigned) === 'finished') {
    return {
      progress: 100,
      label: 'Finalizado',
      statusLabel: 'Finalizado',
      statusVariant: 'default',
      barColor: 'bg-green-500',
    };
  }

  // B) 3/3 fiscal signatures
  if (stageFor(report, signatureCount, hasTreasurerSigned) === 'treasury') {
    return {
      progress: 90,
      label: 'Aguardando Tesouraria',
      statusLabel: 'Aguardando Tesouraria',
      statusVariant: 'secondary',
      barColor: 'bg-amber-500',
    };
  }

  // C) In progress
  const total = report.total_entries || 0;
  const pending = report.pending_count || 0;
  if (total === 0) {
    return {
      progress: 0,
      label: 'Em Revisão',
      statusLabel: 'Em Andamento',
      statusVariant: 'outline',
      barColor: 'bg-primary',
    };
  }

  const reviewed = Math.max(0, Math.min(total, total - pending));
  const base = Math.floor((reviewed / total) * 80);
  const progress = Math.min(base + signatureCount * 3, 89);

  return {
    progress,
    label: 'Em Revisão',
    statusLabel: 'Em Andamento',
    statusVariant: 'outline',
    barColor: 'bg-primary',
  };
};

const FiscalReportsList = ({ onNavigateToPage }: FiscalReportsListProps) => {
  const { data: reports = [], isLoading, isError, refetch, isFetching } = useFiscalReports();
  const [filters, setFilters] = useState(readFilters);
  useEffect(() => { try { sessionStorage.setItem(filterKey, JSON.stringify(filters)); } catch { /* optional persistence */ } }, [filters]);
  const reportIds = useMemo(() => reports.map(r => r.id).sort(), [reports]);
  const statsQuery = useListStats(reportIds);
  const reportStats = statsQuery.data || {};
  const accounts = accountFilterValues(reports.map(report => report.account_type));
  const months = Array.from(new Set(reports.map(r => monthKey(r.competencia)))).sort().reverse();
  const canFilterMine = Object.values(reportStats).some(s => s.hasMySignature !== null);
  const filtered = reports.filter(report => {
    const stats = reportStats[report.id];
    const stage = stageFor(report, stats?.signatureCount || 0, stats?.hasTreasurerSigned || false);
    return (filters.account === 'all' || report.account_type === filters.account)
      && (filters.month === 'all' || monthKey(report.competencia) === filters.month)
      && (filters.stage === 'all' || stage === filters.stage)
      && (filters.signature === 'all'
        || (stage === 'review' && filters.signature === 'council')
        || (stage === 'review' && filters.signature === 'mine' && stats?.hasMySignature === false));
  }).sort((a, b) => {
    const month = monthKey(a.competencia).localeCompare(monthKey(b.competencia));
    return month ? (filters.order === 'oldest' ? month : -month)
      : a.account_type.localeCompare(b.account_type, 'pt-BR') || a.title.localeCompare(b.title, 'pt-BR') || a.id.localeCompare(b.id);
  });
  const grouped = new Map<string, typeof reports>();
  for (const report of filtered) {
    const month = monthKey(report.competencia);
    const group = grouped.get(month) || [];
    group.push(report);
    grouped.set(month, group);
  }
  const setFilter = (key: keyof typeof defaults, value: string) => setFilters(prev => ({ ...prev, [key]: value }));
  const refresh = () => { void refetch(); if (reportIds.length) void statsQuery.refetch(); };
  const isFiltered = filters.account !== 'all' || filters.month !== 'all' || filters.stage !== 'all' || filters.signature !== 'all';
  if (isError || statsQuery.isError) {
    return <Card><CardContent className="py-10 text-center space-y-3"><p>Não foi possível carregar os relatórios ou suas assinaturas.</p><Button variant="outline" onClick={refresh}>Tentar novamente</Button></CardContent></Card>;
  }

  if (isLoading || (reports.length > 0 && !statsQuery.data)) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold">Relatórios para Revisão</h1>
        <p className="text-muted-foreground text-sm md:text-base">
          Selecione um relatório para iniciar a revisão das transações
        </p>
      </div>

      <Card>
        <CardContent className="p-4 md:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-semibold"><Filter className="h-4 w-4 text-primary" /> Filtrar relatórios</h2>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setFilters({ ...defaults })} disabled={!isFiltered && filters.order === 'newest'}>Limpar filtros</Button>
              <Button variant="outline" size="sm" onClick={refresh} disabled={isFetching || statsQuery.isFetching} className="gap-1.5"><RefreshCw className={cn('h-3.5 w-3.5', (isFetching || statsQuery.isFetching) && 'animate-spin')} /> Atualizar</Button>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
            <label className="space-y-1.5 block text-sm font-medium"><span>Conta</span><select className={selectClass} value={filters.account} onChange={e => setFilter('account', e.target.value)}><option value="all">Todas as contas</option>{accounts.map(a => <option key={a} value={a}>{bankAccountLabel(a)}</option>)}</select></label>
            <label className="space-y-1.5 block text-sm font-medium"><span>Competência</span><select className={selectClass} value={filters.month} onChange={e => setFilter('month', e.target.value)}><option value="all">Todos os meses</option>{months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}</select></label>
            <label className="space-y-1.5 block text-sm font-medium"><span>Situação</span><select className={selectClass} value={filters.stage} onChange={e => setFilter('stage', e.target.value)}><option value="all">Todas as situações</option><option value="review">Em andamento</option><option value="treasury">Aguardando Tesouraria</option><option value="finished">Concluídos</option></select></label>
            <label className="space-y-1.5 block text-sm font-medium"><span>Assinaturas</span><select className={selectClass} value={filters.signature} onChange={e => setFilter('signature', e.target.value)}><option value="all">Todas</option><option value="council">Faltam assinaturas fiscais</option>{(canFilterMine || filters.signature === 'mine') && <option value="mine" disabled={!canFilterMine}>Falta minha assinatura</option>}</select></label>
            <label className="space-y-1.5 block text-sm font-medium"><span>Ordem dos meses</span><select className={selectClass} value={filters.order} onChange={e => setFilter('order', e.target.value)}><option value="newest">Mais recentes primeiro</option><option value="oldest">Mais antigos primeiro</option></select></label>
          </div>
          <p role="status" className="text-sm text-muted-foreground">Exibindo <strong className="text-foreground">{filtered.length}</strong> de {reports.length} relatórios</p>
        </CardContent>
      </Card>
      {filtered.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center">
            <FileCheck className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
            <p className="text-muted-foreground">
              {reports.length === 0 ? 'Nenhum relatório disponível para revisão.' : 'Nenhum relatório corresponde aos filtros selecionados.'}
            </p>
            {isFiltered && <Button variant="outline" className="mt-4" onClick={() => setFilters({ ...defaults })}>Limpar filtros</Button>}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          {Array.from(grouped.entries()).map(([month, monthReports]) => (
            <section key={month} className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
                <h2 className="text-lg font-semibold">{monthLabel(month)}</h2>
                <span className="text-sm text-muted-foreground">{monthReports.length} {monthReports.length === 1 ? 'relatório' : 'relatórios'}</span>
              </div>
              {monthReports.map((report) => {
            const stats = reportStats[report.id];
            const signatureCount = stats?.signatureCount || 0;
            const diligenceCount = stats?.diligenceCount || 0;
            const hasTreasurerSigned = stats?.hasTreasurerSigned || false;
            const noChangeCount = Math.max(0, (report.approved_count || 0) - diligenceCount);
            const hasFinalPdf = !!(report.pdf_url || report.status === 'finished' || hasTreasurerSigned);

            const prog = computeReportProgress(report, signatureCount, hasTreasurerSigned);

            return (
              <Card 
                key={report.id} 
                className="hover:border-primary/50 transition-colors cursor-pointer group"
                onClick={() => onNavigateToPage?.(`fiscal-review/${report.id}`)}
              >
                <CardContent className="p-4 md:p-6 space-y-4">
                  {/* Row 1: Title + Status */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-semibold truncate text-base">{report.title}</h3>
                        <Badge variant={prog.statusVariant}>
                          {prog.statusLabel}
                        </Badge>
                        {stageFor(report, signatureCount, hasTreasurerSigned) === 'review' && stats?.hasMySignature === false && (
                          <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-400">Minha assinatura pendente</Badge>
                        )}
                      </div>

                      {/* Row 2: Meta */}
                      <div className="flex flex-wrap gap-3 text-sm text-muted-foreground mt-1">
                        <span className="flex items-center gap-1">
                          <Calendar className="h-3.5 w-3.5" />
                          {report.competencia}
                        </span>
                        <span className="flex items-center gap-1">
                          <Building2 className="h-3.5 w-3.5" />
                          {bankAccountLabel(report.account_type)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Row 3: KPIs */}
                  <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
                    <span className="flex items-center gap-1.5 text-green-600" title="Sem Alterações">
                      <CheckCircle className="h-4 w-4" />
                      Aprovadas: {noChangeCount}
                    </span>
                    <span className="flex items-center gap-1.5 text-orange-500" title="Diligências">
                      <AlertTriangle className="h-4 w-4" />
                      Diligências: {diligenceCount}
                    </span>
                    <span className="flex items-center gap-1.5 text-muted-foreground" title="Pendentes">
                      <Clock className="h-4 w-4" />
                      Pendentes: {report.pending_count || 0}
                    </span>
                    <span className={cn("flex items-center gap-1.5", signatureCount >= 3 ? 'text-green-600' : 'text-muted-foreground')} title="Assinaturas Fiscais">
                      <PenTool className="h-4 w-4" />
                      Fiscais: {signatureCount}/3
                    </span>
                    <span className={cn("flex items-center gap-1.5", hasFinalPdf ? 'text-green-600' : 'text-muted-foreground')} title="PDF Final Tesouraria">
                      <FileText className="h-4 w-4" />
                      Tesouraria: {hasFinalPdf ? 'Sim' : 'Não'}
                    </span>
                  </div>

                  {/* Row 4: Progress + CTA */}
                  <div className="flex items-center gap-3">
                    <div className="flex-1 space-y-1">
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-muted-foreground">{prog.label}</span>
                        <span className="font-medium">{prog.progress}%</span>
                      </div>
                      <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-secondary">
                        <div
                          className={cn("h-full rounded-full transition-all", prog.barColor)}
                          style={{ width: `${prog.progress}%` }}
                        />
                      </div>
                    </div>

                    <Button
                      size="sm"
                      variant="default"
                      className="shrink-0 gap-1"
                      onClick={(e) => {
                        e.stopPropagation();
                        onNavigateToPage?.(`fiscal-review/${report.id}`);
                      }}
                    >
                      Abrir
                      <ArrowRight className="h-4 w-4" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
              })}
            </section>
          ))}
        </div>
      )}
    </div>
  );
};

export default FiscalReportsList;
