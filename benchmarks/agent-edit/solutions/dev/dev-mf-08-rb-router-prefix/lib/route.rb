Route = Struct.new(:method, :path, :handler, keyword_init: true) do
  def self.join_path(prefix, path)
    clean_prefix = prefix.to_s.sub(%r{/+$}, "")
    clean_path = path.to_s.start_with?("/") ? path.to_s : "/#{path}"
    joined = "#{clean_prefix}#{clean_path}"
    joined.empty? ? "/" : joined
  end

  def matches?(req_method, req_path)
    method == req_method && path == req_path
  end
end
