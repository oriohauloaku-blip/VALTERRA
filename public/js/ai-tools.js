/**
 * Valterra Capital - AI Suite & Hard Asset Calculators
 * AI Bullion & Crypto Intelligence, Gold-to-Crypto Ratio, Hard Asset Compound Growth
 */

class ValterraAISuite {
  constructor() {
    this.initAIAdvisor();
  }

  // 1. AI Bullion & Crypto Investment Advisor
  initAIAdvisor() {
    const chatInput = document.getElementById('aiChatInput');
    const sendBtn = document.getElementById('aiSendBtn');
    const messagesContainer = document.getElementById('aiChatMessages');

    if (!sendBtn || !chatInput || !messagesContainer) return;

    const sendMessage = () => {
      const query = chatInput.value.trim();
      if (!query) return;

      this.appendBubble(messagesContainer, query, 'user');
      chatInput.value = '';

      const typingId = this.appendBubble(messagesContainer, 'Analyzing bullion vault holdings & crypto market metrics...', 'bot');

      setTimeout(() => {
        const botEl = document.getElementById(typingId);
        if (botEl) {
          botEl.innerHTML = this.generateAIResponse(query);
          messagesContainer.scrollTop = messagesContainer.scrollHeight;
        }
      }, 1000);
    };

    sendBtn.addEventListener('click', sendMessage);
    chatInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') sendMessage();
    });
  }

  appendBubble(container, text, type) {
    const id = 'msg-' + Math.random().toString(36).substr(2, 9);
    const bubble = document.createElement('div');
    bubble.id = id;
    bubble.className = `chat-bubble ${type}`;
    bubble.innerHTML = text;
    container.appendChild(bubble);
    container.scrollTop = container.scrollHeight;
    return id;
  }

  generateAIResponse(input) {
    const query = input.toLowerCase();

    if (query.includes('gold') || query.includes('bullion') || query.includes('vault') || query.includes('bar')) {
      return `<strong>Valterra Capital Physical Gold Vaulting:</strong><br>
      All client gold is <strong>100% allocated, LBMA Good Delivery 99.99% pure bullion</strong> stored in high-security segregated depository vaults. Each bar features a unique manufacturer serial number (Valcambi, PAMP, Argor-Heraeus) and is insured up to $500M under our institutional vault policy. You may request physical doorstep delivery or instant liquidation anytime.`;
    }

    if (query.includes('bitcoin') || query.includes('crypto') || query.includes('btc') || query.includes('eth')) {
      return `<strong>Institutional Crypto Treasury Protocol:</strong><br>
      Our digital asset custody utilizes <strong>air-gapped Multi-Party Computation (MPC) hardware cold keys</strong>. We run systematic delta-neutral arbitrage and Proof-of-Stake staking, generating <strong>16% to 22% annualized net yield</strong> while eliminating directional market drawdown risk.`;
    }

    if (query.includes('allocation') || query.includes('portfolio') || query.includes('split')) {
      return `<strong>Recommended Sovereign Dual-Pillar Allocation:</strong><br>
      To maximize purchasing power preservation and asymmetric upside, our institutional model recommends:
      <ul style="margin: 0.5rem 0 0.5rem 1.2rem; line-height: 1.6;">
        <li><strong>55%</strong> Allocated Physical Gold Bullion</li>
        <li><strong>25%</strong> Bitcoin (BTC) Cold Treasury</li>
        <li><strong>20%</strong> Gold & Crypto Dual-Yield Arbitrage Fund</li>
      </ul>
      <em>Simulated 5-Year CAGR: 24.6% net with zero fiat counterparty risk.</em>`;
    }

    return `<strong>Valterra Capital Hard Money Intelligence:</strong><br>
    Central bank gold buying and Bitcoin institutional adoption are driving structural supply deficits. Would you like to schedule an allocation briefing with our bullion desk or explore our Bitcoin Treasury Alpha Fund?`;
  }
}

const ArvexisAISuite = ValterraAISuite;

const initValterraAI = () => {
  window.valterraAI = new ValterraAISuite();
  window.arvexisAI = window.valterraAI;
};

if (document.readyState === 'interactive' || document.readyState === 'complete') {
  initValterraAI();
} else {
  document.addEventListener('DOMContentLoaded', initValterraAI);
}
