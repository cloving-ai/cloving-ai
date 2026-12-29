# frozen_string_literal: true

module Catalog
  module Display
    class Formatter
      def format(label, amount)
        "• #{label} — €#{amount}"
      end
    end
  end

  module Export
    class Formatter
      def format(label, amount, code: "EUR")
        "• #{label} — €#{amount} [#{code}]"
      end
    end
  end
end
