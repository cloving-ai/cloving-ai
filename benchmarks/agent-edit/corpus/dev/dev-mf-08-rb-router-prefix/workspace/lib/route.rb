Route = Struct.new(:method, :path, :handler, keyword_init: true) do
  def matches?(req_method, req_path)
    method == req_method && path == req_path
  end
end
