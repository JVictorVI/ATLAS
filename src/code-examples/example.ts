import { BancoPedidos, ServicoEmail } from "./infra";

type Item = { produtoId: string; quantidade: number };

type Pedido = {
  id: string;
  email: string;
  clienteVip: boolean;
  entrega: "normal" | "expressa";
  itens: Item[];
};

export class GerenciadorPedidos {
  private banco = new BancoPedidos();
  private email = new ServicoEmail();

  async calcularOrcamento(pedido: Pedido) {
    let subtotal = 0;
    for (const item of pedido.itens) {
      const produto = await this.banco.buscarProduto(item.produtoId);
      subtotal += produto.precoEmCentavos * item.quantidade;
    }
    const desconto = pedido.clienteVip ? Math.round(subtotal * 0.1) : 0;
    const frete = pedido.entrega === "expressa" ? 2000 : 1000;
    return subtotal - desconto + frete;
  }

  async confirmar(pedido: Pedido) {
    let subtotal = 0;
    for (const item of pedido.itens) {
      const produto = await this.banco.buscarProduto(item.produtoId);
      subtotal += produto.precoEmCentavos * item.quantidade;
    }
    const desconto = pedido.clienteVip ? Math.round(subtotal * 0.1) : 0;
    const frete = pedido.entrega === "expressa" ? 2000 : 1000;
    const total = subtotal - desconto + frete;
    await this.salvarNoBanco(pedido, total);
    await this.enviarConfirmacao(pedido, total);
    return { id: pedido.id, total, status: "confirmado" };
  }

  private async salvarNoBanco(pedido: Pedido, total: number) {
    await this.banco.executar(
      "INSERT INTO pedidos (id, email, itens, total) VALUES (?, ?, ?, ?)",
      [pedido.id, pedido.email, JSON.stringify(pedido.itens), total],
    );
  }

  private async enviarConfirmacao(pedido: Pedido, total: number) {
    const valor = (total / 100).toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL",
    });
    const prazo = pedido.entrega === "expressa" ? "2 dias" : "7 dias";
    await this.email.enviar(
      pedido.email,
      "Pedido confirmado",
      [
        `Olá! Recebemos o pedido ${pedido.id}.`,
        `Total: ${valor}.`,
        `Prazo de entrega: ${prazo}.`,
        "Obrigado pela preferência!",
      ].join("\n"),
    );
  }
}
