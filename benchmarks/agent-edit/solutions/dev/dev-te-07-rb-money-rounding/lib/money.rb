class Money
  attr_reader :cents, :currency

  def initialize(cents, currency = "USD")
    @cents = Integer(cents)
    @currency = currency
  end

  def self.round_half_even(value)
    value.round(half: :even)
  end

  def allocate(weights)
    raise ArgumentError, "weights cannot be empty" if weights.empty?
    total_weight = weights.sum
    raise ArgumentError, "weights sum must be positive" if total_weight <= 0
    shares = weights.map { |w| (@cents * w) / total_weight }
    remainder = @cents - shares.sum
    idx = 0
    while remainder > 0
      shares[idx] += 1
      remainder -= 1
      idx = (idx + 1) % shares.length
    end
    shares.map { |c| Money.new(c, @currency) }
  end

  def format
    sign = @cents < 0 ? "-" : ""
    abs = @cents.abs
    "#{sign}#{@currency} #{abs / 100}.#{Kernel.format('%02d', abs % 100)}"
  end
end
