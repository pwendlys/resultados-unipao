// Cadastro de tipos de conta. As chaves correspondem a extratos.account_type e fiscal_reports.account_type.
export const BANK_ACCOUNTS = [
  { value: 'BOLETOS', label: 'Boletos', description: 'Boletos e pagamentos das mercadorias', color: 'bg-blue-100 text-blue-800' },
  { value: 'MENSALIDADES E TX ADM', label: 'Mensalidades e Tx Adm', description: 'Mensalidades, taxas administrativas e despesas da cooperativa', color: 'bg-orange-100 text-orange-800' },
  { value: 'APORTE E JOIA', label: 'Aporte e Joia', description: 'Aportes, joias e investimentos da cooperativa', color: 'bg-green-100 text-green-800' },
  { value: 'FORNECEDORES E CONTRATOS', label: 'Fornecedores e Contratos', description: 'Operações com fornecedores e contratos', color: 'bg-teal-100 text-teal-800' },
  { value: 'TESOURARIA E COMISSOES', label: 'Tesouraria e Comissões', description: 'Operações da tesouraria e comissões', color: 'bg-amber-100 text-amber-800' },
  { value: 'Cora', label: 'Cora', description: 'Conta bancária Cora', color: 'bg-purple-100 text-purple-800' },
] as const;

export type BankAccountType = (typeof BANK_ACCOUNTS)[number]['value'];

export const bankAccountLabel = (value: string) => BANK_ACCOUNTS.find(account => account.value === value)?.label || value;
export const bankAccountColor = (value: string) => BANK_ACCOUNTS.find(account => account.value === value)?.color || 'bg-gray-100 text-gray-800';

// Include older account keys in existing fiscal reports instead of hiding historical records.
export const accountFilterValues = (existing: string[] = []): string[] =>
  Array.from(new Set([...BANK_ACCOUNTS.map(account => account.value), ...existing]));
