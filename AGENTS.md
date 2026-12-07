# Instruções para agentes

Estas orientações se aplicam ao desenvolvimento e aos testes deste repositório.

## Herdr e hc

- Leia `hc --skill` antes de testar ou controlar o herdr-core. Nunca execute
  `hc server stop`, `hc server restart` ou comandos equivalentes no core do
  usuário sem uma solicitação explícita. Não encerre processos, terminais ou
  janelas do usuário como parte de testes.
- `HOME` e os diretórios XDG temporários, por si só, **não isolam o hc**. Para
  testes que precisem de um core próprio, use um `HC_SESSION` único, um
  `HC_SOCKET` exclusivo dentro de `/tmp` e diretórios XDG temporários. Configure
  o mesmo ambiente em todos os comandos e em qualquer Herdr App de teste.
- Antes de executar operações que alterem o core de teste, compare sua
  identidade e seu PID com os do core do usuário e confirme que ambos são
  diferentes. Confira também o socket e a lista de máquinas. Se não puder
  comprovar o isolamento, não execute a operação. Antes da limpeza, repita a
  verificação e encerre somente processos de teste identificados com segurança.
- Não mude o foco, os spaces ou a configuração da janela em uso para testar.
  Prefira uma instância de teste isolada. Caso um teste precise criar um mod em
  uma árvore Git externa ao repositório, confirme **antes** que todos os seus
  arquivos serão ignorados pelo Git; caso contrário, use `/tmp`.
- Não inicie agentes ou terminais reais para experimentação. Dados temporários
  de teste devem ficar em `/tmp`, ser identificáveis e ser removidos sem tocar
  nos dados do usuário. Preserve boards e configurações existentes.
