module CsvAggregator
  def self.sum_by_region_and_tier(csv_text)
    totals = Hash.new(0)
    lines = csv_text.lines.map(&:strip).reject(&:empty?)
    return totals if lines.length <= 1
    lines[1..].each do |line|
      region, tier, amount = line.split(",").map(&:strip)
      next if region.nil? || tier.nil? || amount.nil?
      totals[[region, tier]] += Integer(amount, 10)
    end
    totals
  end
end
