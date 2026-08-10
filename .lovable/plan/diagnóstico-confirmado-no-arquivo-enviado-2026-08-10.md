## Diagnóstico (confirmado no arquivo enviado)

O arquivo `Conta_secundaria_072026_P.xlsx` tem **5 colunas**: `DATA | DOCUMENTO | HISTÓRICO | INFORMAÇÕES COMPLEMENTARES | VALOR`.

O leitor atual (`src/utils/xlsxProcessor.ts`) tem duas falhas para esse layout:

1. **Coluna errada**: ele lê o valor sempre de `row[3]`, que nesse arquivo é o texto "INFORMAÇÕES COMPLEMENTARES" (ex.: `Pagamento Pix / 00.360.305 0001-04`). O valor real está em `row[4]`. Ao tentar extrair número desse texto, ele junta os dígitos do CPF/CNPJ e gera valores absurdos.
2. **Ponto decimal removido**: no caminho de fallback ele faz `.replace(/\./g, '')` (assumindo ponto de milhar brasileiro). Como as células vêm como **número nativo do Excel** (`-365.7`, `-3101.92`), o ponto decimal é apagado e o valor vira `-3657` / `-310192` — exatamente o efeito de "aparecer muito mais 0 que o real".

## Correção (aditiva, dentro de `src/utils/xlsxProcessor.ts`)

### 1. Detectar as colunas pelo cabeçalho
Antes do loop, localizar a linha de cabeçalho (a que contém `DATA` e `VALOR`) e guardar os índices de `DATA`, `DOCUMENTO`, `HISTÓRICO`, `INFORMAÇÕES COMPLEMENTARES` e `VALOR`.
- Se o cabeçalho for encontrado → usar esses índices.
- Se **não** for encontrado → manter exatamente os índices atuais (`0,1,2,3`), preservando o comportamento para todos os arquivos que já funcionam hoje.

### 2. Tratar valor numérico nativo
Se a célula de valor for `typeof === 'number'`, usar o número **direto** (`type = valor < 0 ? 'saida' : 'entrada'`, `amount = Math.abs(valor)`), sem passar pelas regex de string. Isso elimina a perda do ponto decimal.

### 3. Parse de string mais seguro (só no caminho de texto)
Manter os padrões atuais (`... C`, `... D`, negativo). No fallback de "número simples", decidir o separador decimal em vez de apagar todo ponto:
- Se houver vírgula → formato BR: remove pontos, vírgula vira ponto (comportamento atual).
- Se não houver vírgula e houver um único ponto com 1–2 dígitos depois → tratar o ponto como decimal (não remover).

### 4. Descrição
Quando o cabeçalho for detectado, montar a descrição com `HISTÓRICO` + `INFORMAÇÕES COMPLEMENTARES` (achatando os `\n`), mantendo também a lógica atual de linhas de continuação. `description_raw` continua com data | documento | histórico | valor.

## O que NÃO muda
Nenhuma outra função, hook, componente, schema, RLS ou fluxo. Nada de PDF, categorização, painel fiscal/tesoureiro, upload OFX/CSV/PDF. A alteração fica isolada em `xlsxProcessor.ts` e é retrocompatível: arquivos de 4 colunas seguem pelo mesmo caminho de hoje.

## Verificação
Após a mudança, reprocesso mentalmente/nos logs as linhas conhecidas do arquivo: `VITAL ELETRICA` = saída R$ 1.900,00; `NF427961 STHRETCH` = saída R$ 365,70; `PIX 00.360.305` = saída R$ 3.101,92; `TRANSF.RECEBIDA PIX` = entrada R$ 10.000,00; linhas de SALDO continuam ignoradas.
